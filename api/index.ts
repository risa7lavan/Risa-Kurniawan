import fs from 'node:fs';
import pathNode from 'node:path';
import { GoogleGenAI, Type } from '@google/genai';

type ApiRequest = {
  method?: string;
  url?: string;
  body?: any;
  headers?: Record<string, string | string[] | undefined>;
};

type ApiResponse = {
  status: (code: number) => ApiResponse;
  json: (value: unknown) => void;
  send?: (value: string) => void;
  end?: (value?: string) => void;
  setHeader?: (name: string, value: string) => void;
};

const contentKey = 'site_content_v2';
const adminKey = 'site_admins_v1';

const thumbnailResponseCache = new Map<string, { expiresAt: number; payload: any }>();

const defaultSuperAdmin = {
  id: 'super-admin-risa7lavan',
  username: 'risa7lavan',
  email: 'risa7lavan@gmail.com',
  password: 'Almahyra7$',
  name: 'Risa Kurniawan',
  role: 'Super Admin',
  createdAt: '2026-01-01T00:00:00.000Z',
};

function getSupabaseConfig() {
  const url =
    process.env.SUPABASE_URL ||
    process.env.NEXT_PUBLIC_SUPABASE_URL ||
    process.env.VITE_SUPABASE_URL ||
    process.env.STORAGE_SUPABASE_URL;
  const key =
    process.env.SUPABASE_SECRET_KEY ||
    process.env.SUPABASE_SERVICE_ROLE_KEY ||
    process.env.STORAGE_SUPABASE_SERVICE_ROLE_KEY;
  return { url, key, isConfigured: Boolean(url && key) };
}

async function supabaseRequest(path: string, init: RequestInit = {}) {
  const { url, key, isConfigured } = getSupabaseConfig();
  if (!isConfigured) {
    throw new Error('CONFIG_MISSING: SUPABASE_URL atau SUPABASE_SECRET_KEY / SUPABASE_SERVICE_ROLE_KEY belum disetel.');
  }

  const response = await fetch(`${url}/rest/v1/${path}`, {
    ...init,
    headers: {
      apikey: key!,
      Authorization: `Bearer ${key}`,
      'Content-Type': 'application/json',
      ...(init.headers || {}),
    },
  });

  if (!response.ok) {
    const errorText = await response.text().catch(() => '');
    if (response.status === 404 || errorText.includes('does not exist') || errorText.includes('PGRST204')) {
      throw new Error(`TABLE_NOT_FOUND: Tabel site_content belum ada di Supabase. Status: ${response.status}`);
    }
    throw new Error(`Supabase error [${response.status}]: ${errorText || response.statusText}`);
  }

  const text = await response.text();
  if (!text || !text.trim()) {
    return null;
  }

  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

type SeoCacheEntry = {
  value: any;
  updated_at?: string;
  cachedAt: number;
};

const SEO_CACHE_FRESH_MS = 60_000;
const SEO_CACHE_STALE_MS = 15 * 60_000;
let seoContentCache: SeoCacheEntry | null = null;
let seoInFlightRead: Promise<{ value: any; updated_at?: string; loaded: boolean }> | null = null;

function updateSeoContentCache(value: any, updated_at?: string) {
  if (value && typeof value === 'object') {
    seoContentCache = {
      value,
      updated_at,
      cachedAt: Date.now(),
    };
  }
}

async function readContentRow(signal?: AbortSignal) {
  const rows = await supabaseRequest(
    `site_content?key=eq.${encodeURIComponent(contentKey)}&select=value,updated_at`,
    signal ? { signal } : {}
  );
  const row = rows?.[0] || null;
  if (row?.value) {
    updateSeoContentCache(row.value, row.updated_at);
  }
  return row;
}

async function readContent() {
  const row = await readContentRow();
  return row?.value || null;
}

function sanitizeContentForPublic(content: any) {
  if (!content || typeof content !== 'object') return content;
  if (!Array.isArray(content.adminUsers)) return content;
  return {
    ...content,
    adminUsers: content.adminUsers.map((u: any) => {
      if (!u || typeof u !== 'object') return u;
      const { password: _pw, ...safeAdmin } = u;
      return safeAdmin;
    }),
  };
}

async function writeAdmins(value: unknown) {
  return supabaseRequest('site_content', {
    method: 'POST',
    headers: { Prefer: 'resolution=merge-duplicates,return=minimal' },
    body: JSON.stringify({
      key: adminKey,
      value,
      updated_at: new Date().toISOString(),
    }),
  });
}

async function readAdmins(): Promise<any[]> {
  const rows = await supabaseRequest(`site_content?key=eq.${encodeURIComponent(adminKey)}&select=value`);
  const existing = rows?.[0]?.value;
  if (!Array.isArray(existing) || existing.length === 0) {
    await writeAdmins([defaultSuperAdmin]);
    return [defaultSuperAdmin];
  }
  const hasSuperAdmin = existing.some(
    (item: any) =>
      item?.username?.toLowerCase() === defaultSuperAdmin.username.toLowerCase() &&
      item?.email?.toLowerCase() === defaultSuperAdmin.email.toLowerCase()
  );
  if (!hasSuperAdmin) {
    const merged = [defaultSuperAdmin, ...existing];
    await writeAdmins(merged);
    return merged;
  }
  return existing;
}

function parseJsonBody(body: any): any {
  if (typeof body === 'string') {
    try {
      return body.trim() ? JSON.parse(body) : {};
    } catch {
      return null;
    }
  }
  return body || {};
}

function setNoCacheHeaders(res: ApiResponse) {
  if (typeof res.setHeader === 'function') {
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
    res.setHeader('CDN-Cache-Control', 'no-store');
    res.setHeader('Vercel-CDN-Cache-Control', 'no-store');
    res.setHeader('Pragma', 'no-cache');
    res.setHeader('Expires', '0');
  }
}

function sendError(res: ApiResponse, code: number, message: string, details?: unknown) {
  setNoCacheHeaders(res);
  res.status(code).json({ success: false, error: message, details });
}

function slugify(text: string): string {
  return text
    .toLowerCase()
    .replace(/[^\w\s-]/g, '')
    .trim()
    .replace(/\s+/g, '-');
}

const SEO_SITE_URL = 'https://risakurniawan.web.id';
const SEO_DEFAULT_OG_IMAGE = `${SEO_SITE_URL}/images/hero_creative_workspace_1793775537391.jpg`;

const SEO_MONTH_MAP: Record<string, string> = {
  jan: '01', januari: '01', january: '01',
  feb: '02', februari: '02', february: '02',
  mar: '03', maret: '03', march: '03',
  apr: '04', april: '04',
  mei: '05', may: '05',
  jun: '06', juni: '06', june: '06',
  jul: '07', juli: '07', july: '07',
  agu: '08', ags: '08', agustus: '08', aug: '08', august: '08',
  sep: '09', sept: '09', september: '09',
  okt: '10', oktober: '10', oct: '10', october: '10',
  nov: '11', november: '11',
  des: '12', desember: '12', dec: '12', december: '12',
};

function isSeoContentPublished(item: any, nowMs: number): boolean {
  if (!item || typeof item !== 'object') return false;
  if (item.publishStatus === 'archived') return false;
  if (item.publishStatus !== 'scheduled') return true;
  if (!item.scheduledAt) return true;
  const targetMs = new Date(item.scheduledAt).getTime();
  if (Number.isNaN(targetMs)) return true;
  return targetMs <= nowMs;
}

function formatIsoDateForSitemap(dateInput?: string, fallbackIso?: string): string {
  const fallback =
    fallbackIso && /^\d{4}-\d{2}-\d{2}/.test(fallbackIso)
      ? fallbackIso.slice(0, 10)
      : new Date().toISOString().slice(0, 10);

  if (!dateInput || typeof dateInput !== 'string') return fallback;
  const trimmed = dateInput.trim();
  if (!trimmed) return fallback;
  if (/^\d{4}-\d{2}-\d{2}/.test(trimmed)) return trimmed.slice(0, 10);

  const match = trimmed.match(/^(\d{1,2})\s+([a-zA-Z]+)\s+(\d{4})$/);
  if (match) {
    const day = match[1].padStart(2, '0');
    const month = SEO_MONTH_MAP[match[2].toLowerCase()];
    if (month) return `${match[3]}-${month}-${day}`;
  }

  const parsed = new Date(trimmed);
  if (!Number.isNaN(parsed.getTime())) return parsed.toISOString().slice(0, 10);
  return fallback;
}

function escapeSeoXml(value: unknown): string {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function escapeSeoHtml(value: unknown): string {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function toSafeOgImageUrl(imgPath?: string): string {
  if (!imgPath || typeof imgPath !== 'string') return SEO_DEFAULT_OG_IMAGE;
  const trimmed = imgPath.trim();
  if (!trimmed || trimmed.startsWith('data:') || trimmed.startsWith('javascript:')) {
    return SEO_DEFAULT_OG_IMAGE;
  }
  const normalizedLegacy = trimmed.replace(
    /^https?:\/\/(?:risakurniawan\.vercel\.app|www\.risakurniawan\.web\.id|risakurniawan\.web\.id|rkurniawan\.my\.id|www\.rkurniawan\.my\.id)(?=\/|$)/i,
    SEO_SITE_URL
  );
  if (normalizedLegacy.startsWith('https://') || normalizedLegacy.startsWith('http://')) {
    return normalizedLegacy;
  }
  return `${SEO_SITE_URL}${normalizedLegacy.startsWith('/') ? '' : '/'}${normalizedLegacy}`;
}

function safeJsonLdString(jsonObj: Record<string, unknown>): string {
  return JSON.stringify(jsonObj)
    .replace(/</g, '\\u003c')
    .replace(/>/g, '\\u003e')
    .replace(/&/g, '\\u0026');
}

function normalizeSeoRoutePath(rawPath: string): string {
  const withoutQuery = String(rawPath || '/').split('?')[0].split('#')[0];
  const collapsed = withoutQuery.replace(/\/+/g, '/');
  const trimmed = collapsed.replace(/\/+$/, '');
  if (!trimmed || trimmed === '/index.html') return '/';
  return trimmed;
}

const FALLBACK_PROJECTS = [
  { slug: 'klinik-hardware-id', title: 'KlinikHardware.id — Website Profil & Reservasi Servis IT', shortDescription: 'Website profil usaha servis komputer dan laptop.' },
  { slug: 'bumiaksara-store-ecommerce', title: 'BumiAksara Store — Platform E-Commerce Buku & Alat Tulis', shortDescription: 'Platform toko online modern dengan katalog responsif.' },
  { slug: 'pt-surya-mega-integrasi', title: 'PT Surya Mega Integrasi — Website Korporat Sistem IT', shortDescription: 'Website korporat B2B infrastruktur dan solusi IT.' },
  { slug: 'technusantara-portal-media', title: 'TechNusantara — Portal Berita & Media Teknologi', shortDescription: 'Portal media digital cepat dengan manajemen kategori.' },
  { slug: 'edutalenta-hub-training', title: 'EduTalenta Hub — Platform Pelatihan & Kursus Digital', shortDescription: 'Website edukasi dan pendaftaran kelas online.' },
  { slug: 'restotaste-cafe-emenu', title: 'RestoTaste Café — Sistem E-Menu & Pemesanan Meja', shortDescription: 'Aplikasi menu digital QR untuk kafe dan restoran.' },
];

const FALLBACK_TUTORIALS = [
  { slug: 'instalasi-windows-11-bersih-laptop-baru', title: 'Panduan Lengkap Instalasi Bersih (Clean Install) Windows 11 di Laptop & PC', summary: 'Langkah sistematis melakukan instalasi ulang Windows 11.' },
  { slug: 'panduan-troubleshooting-wifi-jaringan-kantor', title: 'Troubleshooting Wi-Fi Terhubung Tapi Tidak Ada Akses Internet', summary: 'Panduan perbaikan koneksi Wi-Fi dan reset DNS/Winsock.' },
  { slug: 'troubleshooting-laptop-lemot-ssd', title: 'Mengatasi Laptop Lemot & Penggunaan Disk 100% di Windows', summary: 'Optimasi startup, background service, dan upgrade SSD.' },
  { slug: 'cara-cek-kesehatan-ssd-dan-harddisk', title: 'Cara Cek Kesehatan SSD dan Harddisk (SMART Status)', summary: 'Pemeriksaan kesehatan drive menggunakan CrystalDiskInfo.' },
  { slug: 'mengatasi-blue-screen-bsod-windows', title: 'Cara Mengatasi Blue Screen (BSOD) di Windows 10 dan Windows 11', summary: 'Diagnosa kode error BSOD, driver, dan file sistem SFC/DISM.' },
  { slug: 'cara-membuat-bootable-usb-rufus', title: 'Cara Membuat Bootable USB Windows 11 dengan Rufus (UEFI GPT)', summary: 'Panduan lengkap menyiapkan flashdisk installer Windows.' },
];

const FALLBACK_ARTICLES = [
  { slug: 'masa-depan-it-support-era-ai', title: 'Masa Depan IT Support di Era AI: Apakah Peran Teknisi Akan Tergantikan?', summary: 'Analisis pergeseran peran IT Support di era AI.' },
  { slug: 'ssd-nvme-vs-sata-panduan-memilih', title: 'SSD NVMe vs SATA: Panduan Memilih Upgrade Penyimpanan Laptop', summary: 'Perbandingan kecepatan, kompatibilitas, dan rasio harga.' },
  { slug: 'keamanan-siber-dasar-komputer-kantor', title: 'Keamanan Siber Dasar untuk Komputer Kantor dan Bisnis Kecil', summary: 'Langkah praktis melindungi data usaha dari phishing dan ransomware.' },
  { slug: 'windows-defender-apakah-cukup', title: 'Apakah Windows Defender Sudah Cukup di Tahun 2026?', summary: 'Evaluasi kemampuan proteksi bawaan Windows 11.' },
  { slug: 'pentingnya-thermal-paste-laptop', title: 'Pentingnya Penggantian Thermal Paste untuk Mencegah Overheating Laptop', summary: 'Dampak suhu CPU terhadap performa dan umur laptop.' },
];

function buildDynamicSitemapXml(content: any | null, contentUpdatedAt?: string | null): string {
  const nowMs = Date.now();
  const todayIso = new Date(nowMs).toISOString().slice(0, 10);
  const globalLastMod = formatIsoDateForSitemap(contentUpdatedAt || undefined, todayIso);

  const rawProjects =
    Array.isArray(content?.projects) && content.projects.length > 0
      ? content.projects
      : FALLBACK_PROJECTS;
  const rawTutorials =
    Array.isArray(content?.tutorials) && content.tutorials.length > 0
      ? content.tutorials
      : FALLBACK_TUTORIALS;
  const rawArticles =
    Array.isArray(content?.articles) && content.articles.length > 0
      ? content.articles
      : FALLBACK_ARTICLES;

  const publishedProjects = rawProjects.filter((p: any) => p && p.slug && p.publishStatus !== 'archived');
  const publishedTutorials = rawTutorials.filter((t: any) => t && t.slug && isSeoContentPublished(t, nowMs));
  const publishedArticles = rawArticles.filter((a: any) => a && a.slug && isSeoContentPublished(a, nowMs));

  const entries: Array<{ loc: string; lastmod: string; changefreq: string; priority: string }> = [
    { loc: `${SEO_SITE_URL}/`, lastmod: globalLastMod, changefreq: 'weekly', priority: '1.0' },
    { loc: `${SEO_SITE_URL}/projects`, lastmod: globalLastMod, changefreq: 'weekly', priority: '0.9' },
    { loc: `${SEO_SITE_URL}/services`, lastmod: globalLastMod, changefreq: 'weekly', priority: '0.9' },
    { loc: `${SEO_SITE_URL}/tutorials`, lastmod: globalLastMod, changefreq: 'weekly', priority: '0.9' },
    { loc: `${SEO_SITE_URL}/articles`, lastmod: globalLastMod, changefreq: 'daily', priority: '0.9' },
    { loc: `${SEO_SITE_URL}/designs`, lastmod: globalLastMod, changefreq: 'monthly', priority: '0.7' },
    { loc: `${SEO_SITE_URL}/about`, lastmod: globalLastMod, changefreq: 'monthly', priority: '0.8' },
    { loc: `${SEO_SITE_URL}/contact`, lastmod: globalLastMod, changefreq: 'monthly', priority: '0.8' },
  ];

  for (const project of publishedProjects) {
    entries.push({
      loc: `${SEO_SITE_URL}/project/${encodeURIComponent(String(project.slug))}`,
      lastmod: formatIsoDateForSitemap(project.updatedDate || project.publishedDate, globalLastMod),
      changefreq: 'monthly',
      priority: '0.7',
    });
  }
  for (const tutorial of publishedTutorials) {
    entries.push({
      loc: `${SEO_SITE_URL}/tutorial/${encodeURIComponent(String(tutorial.slug))}`,
      lastmod: formatIsoDateForSitemap(tutorial.updatedDate || tutorial.publishedDate || tutorial.scheduledAt, globalLastMod),
      changefreq: 'monthly',
      priority: '0.8',
    });
  }
  for (const article of publishedArticles) {
    entries.push({
      loc: `${SEO_SITE_URL}/article/${encodeURIComponent(String(article.slug))}`,
      lastmod: formatIsoDateForSitemap(article.updatedDate || article.publishedDate || article.scheduledAt, globalLastMod),
      changefreq: 'monthly',
      priority: '0.8',
    });
  }

  const seenLocs = new Set<string>();
  const urlBlocks = entries
    .filter((entry) => {
      if (seenLocs.has(entry.loc)) return false;
      seenLocs.add(entry.loc);
      return true;
    })
    .map(
      (u) => `  <url>
    <loc>${escapeSeoXml(u.loc)}</loc>
    <lastmod>${escapeSeoXml(u.lastmod)}</lastmod>
    <changefreq>${u.changefreq}</changefreq>
    <priority>${u.priority}</priority>
  </url>`
    )
    .join('\n');

  return `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${urlBlocks}
</urlset>
`;
}

function resolvePageSeoMetadata(rawPath: string, content: any | null, hasLoadedData = true) {
  const cleanPath = normalizeSeoRoutePath(rawPath);
  const nowMs = Date.now();
  const profile = content?.profile || {};

  const projects =
    Array.isArray(content?.projects) && content.projects.length > 0
      ? content.projects.filter((p: any) => p && p.publishStatus !== 'archived')
      : FALLBACK_PROJECTS;
  const services = Array.isArray(content?.services) ? content.services : [];
  const tutorials = (
    Array.isArray(content?.tutorials) && content.tutorials.length > 0
      ? content.tutorials
      : FALLBACK_TUTORIALS
  ).filter((t: any) => t && isSeoContentPublished(t, nowMs));
  const articles = (
    Array.isArray(content?.articles) && content.articles.length > 0
      ? content.articles
      : FALLBACK_ARTICLES
  ).filter((a: any) => a && isSeoContentPublished(a, nowMs));

  const ownerName = profile.name || 'Risa Kurniawan';
  const brandTitle = ownerName;
  const defaultDesc =
    'Website resmi Risa Kurniawan (risakurniawan.web.id) — Web Developer berbantuan AI, IT Support Specialist, dan Data Entry profesional di Indonesia. Jelajahi portofolio, tutorial IT, dan layanan jasa.';

  const socialUrls =
    Array.isArray(profile.socialMedia) && profile.socialMedia.length > 0
      ? profile.socialMedia.map((s: any) => s.url).filter(Boolean)
      : [
          profile.githubUrl || 'https://github.com/risa7lavan',
          profile.linkedinUrl || 'https://linkedin.com/in/risakurniawan',
          profile.instagramUrl || 'https://instagram.com/risa7lavan',
          profile.telegramUrl || 'https://t.me/risa7lavan',
        ].filter(Boolean);

  const personEntity: Record<string, unknown> = {
    '@type': 'Person',
    '@id': `${SEO_SITE_URL}/#person`,
    name: ownerName,
    givenName: 'Risa',
    familyName: 'Kurniawan',
    alternateName: ['R. Kurniawan', `${ownerName} Web Developer`, `${ownerName} IT Support`],
    url: `${SEO_SITE_URL}/`,
    mainEntityOfPage: { '@id': `${SEO_SITE_URL}/#profilepage` },
    image: toSafeOgImageUrl(profile.avatarUrl || profile.heroImageUrl),
    jobTitle: profile.roleTitle || 'Web Developer · IT Support Specialist · Data Entry Specialist',
    description: profile.aboutShort || defaultDesc,
    email: profile.email ? `mailto:${profile.email}` : 'mailto:risa7lavan@gmail.com',
    telephone: profile.phone || '+6281297770752',
    nationality: { '@type': 'Country', name: 'Indonesia' },
    address: {
      '@type': 'PostalAddress',
      addressCountry: 'ID',
      addressLocality: profile.location || 'Indonesia',
    },
    hasOccupation: [
      { '@type': 'Occupation', name: 'Web Developer' },
      { '@type': 'Occupation', name: 'IT Support Specialist' },
      { '@type': 'Occupation', name: 'Data Entry Specialist' },
    ],
    sameAs: socialUrls,
    knowsAbout: [
      'Web Development',
      'AI-Assisted Web Development',
      'React',
      'TypeScript',
      'IT Support',
      'Windows Troubleshooting',
      'Computer Hardware & Networking',
      'Data Entry Specialist',
      'Microsoft Excel & Google Sheets',
    ],
  };

  let statusCode = 200;
  let path = cleanPath;
  let title = `${ownerName} — Web Developer, IT Support & Data Entry`;
  let description = defaultDesc;
  let robots = 'index, follow, max-image-preview:large, max-snippet:-1, max-video-preview:-1';
  let ogType: 'website' | 'article' = 'website';
  let image = toSafeOgImageUrl(profile.heroImageUrl);
  const graph: Record<string, unknown>[] = [];
  let noscriptExtra = '';

  if (cleanPath === '/admin' || cleanPath.startsWith('/admin/')) {
    path = '/admin';
    title = `Panel Admin — ${profile.brandTitle || 'RISA KURNIAWAN'}`;
    description = 'Dashboard pengelolaan konten website.';
    robots = 'noindex, nofollow';
    noscriptExtra = `<p>${escapeSeoHtml(description)}</p>`;
  } else if (cleanPath === '/projects') {
    title = `Portofolio Proyek Website — ${ownerName}`;
    description = `Kumpulan proyek pembuatan website modern, e-commerce, dan sistem informasi web yang dibangun oleh ${ownerName}.`;
    graph.push(personEntity, {
      '@type': 'CollectionPage',
      url: `${SEO_SITE_URL}/projects`,
      name: title,
      description,
      isPartOf: { '@id': `${SEO_SITE_URL}/#website` },
    });
    noscriptExtra = `<ul>${projects
      .slice(0, 12)
      .map((p: any) => `<li><a href="/project/${encodeURIComponent(p.slug)}">${escapeSeoHtml(p.title)}</a> — ${escapeSeoHtml(p.shortDescription)}</li>`)
      .join('')}</ul>`;
  } else if (cleanPath.startsWith('/project/')) {
    const slug = decodeURIComponent(cleanPath.slice('/project/'.length));
    const project = projects.find((p: any) => p.slug === slug);
    if (project) {
      path = `/project/${encodeURIComponent(project.slug)}`;
      title = `${project.title} — Studi Kasus Web oleh ${ownerName}`;
      description = project.shortDescription || project.purpose || defaultDesc;
      image = toSafeOgImageUrl(project.thumbnail);
      ogType = 'article';
      graph.push(
        personEntity,
        {
          '@type': 'CreativeWork',
          name: project.title,
          description,
          url: `${SEO_SITE_URL}${path}`,
          image,
          author: { '@id': `${SEO_SITE_URL}/#person` },
          keywords: Array.isArray(project.techStack) ? project.techStack.join(', ') : '',
          dateCreated: project.year,
        },
        {
          '@type': 'BreadcrumbList',
          itemListElement: [
            { '@type': 'ListItem', position: 1, name: 'Beranda', item: `${SEO_SITE_URL}/` },
            { '@type': 'ListItem', position: 2, name: 'Proyek Web', item: `${SEO_SITE_URL}/projects` },
            { '@type': 'ListItem', position: 3, name: project.title, item: `${SEO_SITE_URL}${path}` },
          ],
        }
      );
      noscriptExtra = `<article><p>${escapeSeoHtml(project.fullDescription || description)}</p></article>`;
    } else {
      statusCode = hasLoadedData ? 404 : 200;
      path = `/project/${encodeURIComponent(slug)}`;
      title = `Proyek Tidak Ditemukan — ${ownerName}`;
      description = 'Halaman proyek yang Anda cari tidak tersedia atau telah diarsipkan.';
      robots = 'noindex, follow';
      noscriptExtra = `<p>${escapeSeoHtml(description)}</p>`;
    }
  } else if (cleanPath === '/services') {
    title = `Jasa Pembuatan Website, IT Support & Data Entry — ${ownerName}`;
    description = `Layanan profesional ${ownerName}: pembuatan website modern AI, servis & troubleshooting komputer/jaringan IT Support, dan pengolahan Data Entry presisi.`;
    const activeServices = services.filter((s: any) => s.isActive !== false);
    graph.push(
      personEntity,
      {
        '@type': 'Service',
        serviceType: 'Web Development, IT Support & Data Entry Services',
        provider: { '@id': `${SEO_SITE_URL}/#person` },
        areaServed: { '@type': 'Country', name: 'Indonesia' },
        hasOfferCatalog: {
          '@type': 'OfferCatalog',
          name: 'Katalog Layanan Teknologi',
          itemListElement: activeServices.map((srv: any) => ({
            '@type': 'Offer',
            itemOffered: {
              '@type': 'Service',
              name: srv.title,
              description: srv.shortDescription,
              category: srv.category,
            },
          })),
        },
      },
      {
        '@type': 'BreadcrumbList',
        itemListElement: [
          { '@type': 'ListItem', position: 1, name: 'Beranda', item: `${SEO_SITE_URL}/` },
          { '@type': 'ListItem', position: 2, name: 'Jasa & Layanan', item: `${SEO_SITE_URL}/services` },
        ],
      }
    );
    noscriptExtra = `<ul>${activeServices
      .map((s: any) => `<li><strong>${escapeSeoHtml(s.title)}</strong>: ${escapeSeoHtml(s.shortDescription)}</li>`)
      .join('')}</ul>`;
  } else if (cleanPath === '/tutorials') {
    title = `Panduan & Tutorial IT Support Praktis — ${ownerName}`;
    description = `Dokumentasi langkah demi langkah solusi teknis IT Support: instalasi Windows, troubleshooting Wi-Fi, BSOD, dan perawatan SSD oleh ${ownerName}.`;
    graph.push(personEntity, {
      '@type': 'CollectionPage',
      url: `${SEO_SITE_URL}/tutorials`,
      name: title,
      description,
    });
    noscriptExtra = `<ul>${tutorials
      .slice(0, 25)
      .map((t: any) => `<li><a href="/tutorial/${encodeURIComponent(t.slug)}">${escapeSeoHtml(t.title)}</a> — ${escapeSeoHtml(t.summary)}</li>`)
      .join('')}</ul>`;
  } else if (cleanPath.startsWith('/tutorial/')) {
    const slug = decodeURIComponent(cleanPath.slice('/tutorial/'.length));
    const tutorial = tutorials.find((t: any) => t.slug === slug);
    if (tutorial) {
      path = `/tutorial/${encodeURIComponent(tutorial.slug)}`;
      title = tutorial.seoTitle || `${tutorial.title} — Tutorial IT oleh ${ownerName}`;
      description = tutorial.metaDescription || tutorial.summary || defaultDesc;
      image = toSafeOgImageUrl(tutorial.thumbnail);
      ogType = 'article';
      const combinedKeywords = Array.from(
        new Set(
          [
            tutorial.focusKeyword,
            ...(Array.isArray(tutorial.supportingKeywords) ? tutorial.supportingKeywords : []),
            tutorial.category,
            tutorial.difficulty,
          ].filter(Boolean)
        )
      );
      graph.push(
        personEntity,
        {
          '@type': 'HowTo',
          name: tutorial.title,
          description,
          image,
          totalTime: `PT${tutorial.readTimeMinutes || 10}M`,
          keywords: combinedKeywords.join(', '),
          step: Array.isArray(tutorial.steps)
            ? tutorial.steps.map((s: any, idx: number) => ({
                '@type': 'HowToStep',
                position: s.stepNumber || idx + 1,
                name: s.title,
                text: s.description,
              }))
            : [],
        },
        {
          '@type': 'BreadcrumbList',
          itemListElement: [
            { '@type': 'ListItem', position: 1, name: 'Beranda', item: `${SEO_SITE_URL}/` },
            { '@type': 'ListItem', position: 2, name: 'Tutorial IT', item: `${SEO_SITE_URL}/tutorials` },
            { '@type': 'ListItem', position: 3, name: tutorial.title, item: `${SEO_SITE_URL}${path}` },
          ],
        }
      );
      if (Array.isArray(tutorial.faqs) && tutorial.faqs.length > 0) {
        graph.push({
          '@type': 'FAQPage',
          mainEntity: tutorial.faqs.map((faq: any) => ({
            '@type': 'Question',
            name: faq.question,
            acceptedAnswer: { '@type': 'Answer', text: faq.answer },
          })),
        });
      }
      const stepsHtml = Array.isArray(tutorial.steps)
        ? `<ol>${tutorial.steps.map((s: any) => `<li><h2>${escapeSeoHtml(s.title)}</h2><p>${escapeSeoHtml(s.description)}</p></li>`).join('')}</ol>`
        : '';
      noscriptExtra = `<article><p>${escapeSeoHtml(tutorial.introduction || tutorial.summary || description)}</p>${stepsHtml}</article>`;
    } else {
      statusCode = hasLoadedData ? 404 : 200;
      path = `/tutorial/${encodeURIComponent(slug)}`;
      title = `Tutorial Tidak Ditemukan — ${ownerName}`;
      description = 'Tutorial IT yang Anda cari tidak tersedia atau telah diarsipkan.';
      robots = 'noindex, follow';
      noscriptExtra = `<p>${escapeSeoHtml(description)}</p>`;
    }
  } else if (cleanPath === '/articles') {
    title = `Artikel & Wawasan Teknologi IT — ${ownerName}`;
    description = `Artikel mendalam seputar perkembangan teknologi AI, panduan keamanan siber, perbandingan hardware, dan tips produktivitas IT oleh ${ownerName}.`;
    graph.push(personEntity, {
      '@type': 'Blog',
      url: `${SEO_SITE_URL}/articles`,
      name: title,
      description,
      author: { '@id': `${SEO_SITE_URL}/#person` },
    });
    noscriptExtra = `<ul>${articles
      .slice(0, 25)
      .map((a: any) => `<li><a href="/article/${encodeURIComponent(a.slug)}">${escapeSeoHtml(a.title)}</a> — ${escapeSeoHtml(a.summary)}</li>`)
      .join('')}</ul>`;
  } else if (cleanPath.startsWith('/article/')) {
    const slug = decodeURIComponent(cleanPath.slice('/article/'.length));
    const article = articles.find((a: any) => a.slug === slug);
    if (article) {
      path = `/article/${encodeURIComponent(article.slug)}`;
      title = article.seoTitle || `${article.title} — ${ownerName}`;
      description = article.metaDescription || article.summary || defaultDesc;
      image = toSafeOgImageUrl(article.thumbnail);
      ogType = 'article';
      const combinedKeywords = Array.from(
        new Set(
          [
            article.focusKeyword,
            ...(Array.isArray(article.supportingKeywords) ? article.supportingKeywords : []),
            ...(Array.isArray(article.tags) ? article.tags : []),
          ].filter(Boolean)
        )
      );
      graph.push(
        personEntity,
        {
          '@type': 'BlogPosting',
          headline: article.title,
          description,
          image,
          url: `${SEO_SITE_URL}${path}`,
          author: { '@id': `${SEO_SITE_URL}/#person` },
          publisher: { '@id': `${SEO_SITE_URL}/#person` },
          keywords: combinedKeywords.join(', '),
        },
        {
          '@type': 'BreadcrumbList',
          itemListElement: [
            { '@type': 'ListItem', position: 1, name: 'Beranda', item: `${SEO_SITE_URL}/` },
            { '@type': 'ListItem', position: 2, name: 'Artikel', item: `${SEO_SITE_URL}/articles` },
            { '@type': 'ListItem', position: 3, name: article.title, item: `${SEO_SITE_URL}${path}` },
          ],
        }
      );
      if (Array.isArray(article.faqs) && article.faqs.length > 0) {
        graph.push({
          '@type': 'FAQPage',
          mainEntity: article.faqs.map((faq: any) => ({
            '@type': 'Question',
            name: faq.question,
            acceptedAnswer: { '@type': 'Answer', text: faq.answer },
          })),
        });
      }
      const sectionsHtml = Array.isArray(article.sections)
        ? article.sections
            .map(
              (sec: any) =>
                `<section><h2>${escapeSeoHtml(sec.heading)}</h2>${(Array.isArray(sec.paragraphs) ? sec.paragraphs : [])
                  .map((p: string) => `<p>${escapeSeoHtml(p)}</p>`)
                  .join('')}</section>`
            )
            .join('')
        : '';
      noscriptExtra = `<article><p>${escapeSeoHtml(article.summary || description)}</p>${sectionsHtml}</article>`;
    } else {
      statusCode = hasLoadedData ? 404 : 200;
      path = `/article/${encodeURIComponent(slug)}`;
      title = `Artikel Tidak Ditemukan — ${ownerName}`;
      description = 'Artikel yang Anda cari tidak tersedia atau telah diarsipkan.';
      robots = 'noindex, follow';
      noscriptExtra = `<p>${escapeSeoHtml(description)}</p>`;
    }
  } else if (cleanPath === '/designs') {
    title = `Galeri Desain & Identitas Visual — ${ownerName}`;
    description = `Eksplorasi desain visual, poster tipografi Swiss, dan sistem identitas merek oleh ${ownerName}.`;
    graph.push(personEntity, {
      '@type': 'CollectionPage',
      url: `${SEO_SITE_URL}/designs`,
      name: title,
      description,
    });
  } else if (cleanPath === '/about') {
    title = `${ownerName} — Profil Resmi, Keahlian & Perjalanan Karier`;
    description = `Kenali profil lengkap ${ownerName} (${profile.roleTitle || 'Web Developer · IT Support Specialist · Data Entry Specialist'}): latar belakang teknis, matriks keahlian web development, IT Support, dan data entry.`;
    graph.push(
      personEntity,
      {
        '@type': 'ProfilePage',
        url: `${SEO_SITE_URL}/about`,
        name: title,
        mainEntity: { '@id': `${SEO_SITE_URL}/#person` },
      },
      {
        '@type': 'BreadcrumbList',
        itemListElement: [
          { '@type': 'ListItem', position: 1, name: 'Beranda', item: `${SEO_SITE_URL}/` },
          { '@type': 'ListItem', position: 2, name: 'Tentang', item: `${SEO_SITE_URL}/about` },
        ],
      }
    );
    noscriptExtra = Array.isArray(profile.aboutFull)
      ? profile.aboutFull.map((p: string) => `<p>${escapeSeoHtml(p)}</p>`).join('')
      : '';
  } else if (cleanPath === '/contact') {
    title = `Hubungi ${ownerName} — Konsultasi Web, IT Support & Data Entry`;
    description = `Konsultasikan kebutuhan pembuatan website, perbaikan komputer/jaringan IT Support, atau jasa entri data dengan ${ownerName} via WhatsApp atau email.`;
    graph.push(
      personEntity,
      {
        '@type': 'ContactPage',
        url: `${SEO_SITE_URL}/contact`,
        name: title,
        description,
        mainEntity: { '@id': `${SEO_SITE_URL}/#person` },
      },
      {
        '@type': 'BreadcrumbList',
        itemListElement: [
          { '@type': 'ListItem', position: 1, name: 'Beranda', item: `${SEO_SITE_URL}/` },
          { '@type': 'ListItem', position: 2, name: 'Kontak', item: `${SEO_SITE_URL}/contact` },
        ],
      }
    );
  } else {
    path = '/';
    title = `${ownerName} — Web Developer, IT Support & Data Entry`;
    graph.push(
      {
        '@type': 'WebSite',
        '@id': `${SEO_SITE_URL}/#website`,
        url: `${SEO_SITE_URL}/`,
        name: ownerName,
        alternateName: [
          profile.brandTitle || 'RISA KURNIAWAN',
          'R. Kurniawan',
          `Portofolio ${ownerName}`,
          'risakurniawan.web.id',
        ],
        description,
        inLanguage: 'id-ID',
        publisher: { '@id': `${SEO_SITE_URL}/#person` },
      },
      personEntity,
      {
        '@type': 'ProfilePage',
        '@id': `${SEO_SITE_URL}/#profilepage`,
        url: `${SEO_SITE_URL}/`,
        name: `${ownerName} — Portofolio & Ruang Kerja Digital Resmi`,
        isPartOf: { '@id': `${SEO_SITE_URL}/#website` },
        mainEntity: { '@id': `${SEO_SITE_URL}/#person` },
      }
    );
  }

  const canonicalUrl = `${SEO_SITE_URL}${path === '/' ? '/' : path}`;
  const jsonLd = {
    '@context': 'https://schema.org',
    '@graph': graph.length > 0 ? graph : [personEntity],
  };

  const noscriptHtml = `<noscript>
      <main>
        <h1>${escapeSeoHtml(title)}</h1>
        <p>${escapeSeoHtml(description)}</p>
${noscriptExtra ? `        ${noscriptExtra}\n` : ''}        <nav aria-label="Navigasi Halaman Utama">
          <ul>
            <li><a href="/">Beranda — Risa Kurniawan</a></li>
            <li><a href="/about">Tentang Risa Kurniawan</a></li>
            <li><a href="/services">Jasa &amp; Layanan IT</a></li>
            <li><a href="/projects">Portofolio Proyek Website</a></li>
            <li><a href="/tutorials">Tutorial &amp; Dokumentasi IT Support</a></li>
            <li><a href="/articles">Artikel &amp; Wawasan Teknologi</a></li>
            <li><a href="/designs">Galeri Desain</a></li>
            <li><a href="/contact">Hubungi Risa Kurniawan</a></li>
          </ul>
        </nav>
      </main>
    </noscript>`;

  return { statusCode, path, title, description, canonicalUrl, robots, ogType, image, brandTitle, jsonLd, noscriptHtml };
}

function injectSeoIntoHtml(htmlTemplate: string, seo: ReturnType<typeof resolvePageSeoMetadata>): string {
  const safeTitle = escapeSeoHtml(seo.title);
  const safeDesc = escapeSeoHtml(seo.description);
  const safeRobots = escapeSeoHtml(seo.robots);
  const safeCanonical = escapeSeoHtml(seo.canonicalUrl);
  const safeImage = escapeSeoHtml(seo.image);
  const safeBrand = escapeSeoHtml(seo.brandTitle);
  const safeJsonLd = safeJsonLdString(seo.jsonLd);

  const headBlock = `<!-- SEO_META_START -->
    <title>${safeTitle}</title>
    <meta name="description" content="${safeDesc}" />
    <meta name="robots" id="robots-meta" content="${safeRobots}" />
    <meta name="author" content="Risa Kurniawan" />
    <meta name="application-name" content="Risa Kurniawan" />
    <meta name="apple-mobile-web-app-title" content="Risa Kurniawan" />
    <meta name="theme-color" content="#1C1917" />
    <link rel="icon" type="image/png" href="/assets/aistudio/Gemini_Generated_Image_2213e6881f624701_5c7f11bd.png" />
    <link rel="shortcut icon" type="image/png" href="/assets/aistudio/Gemini_Generated_Image_2213e6881f624701_5c7f11bd.png" />
    <link rel="apple-touch-icon" href="/assets/aistudio/Gemini_Generated_Image_2213e6881f624701_5c7f11bd.png" />
    <link rel="canonical" id="canonical-link" href="${safeCanonical}" />
    <meta property="og:type" content="${seo.ogType}" />
    <meta property="og:locale" content="id_ID" />
    <meta property="og:url" id="og-url-meta" content="${safeCanonical}" />
    <meta property="og:title" content="${safeTitle}" />
    <meta property="og:description" content="${safeDesc}" />
    <meta property="og:image" content="${safeImage}" />
    <meta property="og:image:alt" content="${safeTitle}" />
    <meta property="og:image:width" content="1200" />
    <meta property="og:image:height" content="630" />
    <meta property="og:site_name" content="${safeBrand}" />
    <meta name="twitter:card" content="summary_large_image" />
    <meta name="twitter:title" content="${safeTitle}" />
    <meta name="twitter:description" content="${safeDesc}" />
    <meta name="twitter:image" content="${safeImage}" />
    <!-- SEO_META_END -->`;

  const jsonLdBlock = `<!-- SEO_JSONLD_START -->
    <script id="dynamic-seo-jsonld" type="application/ld+json">${safeJsonLd}</script>
    <!-- SEO_JSONLD_END -->`;

  const noscriptBlock = `<!-- SEO_NOSCRIPT_START -->
    ${seo.noscriptHtml}
    <!-- SEO_NOSCRIPT_END -->`;

  let output = htmlTemplate;
  output = output.replace(/<!--\s*SEO_META_START\s*-->[\s\S]*?<!--\s*SEO_META_END\s*-->/, headBlock);
  output = output.replace(/<!--\s*SEO_JSONLD_START\s*-->[\s\S]*?<!--\s*SEO_JSONLD_END\s*-->/, jsonLdBlock);
  output = output.replace(/<!--\s*SEO_NOSCRIPT_START\s*-->[\s\S]*?<!--\s*SEO_NOSCRIPT_END\s*-->/, noscriptBlock);
  return output;
}

function sendRaw(res: ApiResponse, code: number, contentType: string, body: string) {
  if (typeof res.setHeader === 'function') {
    res.setHeader('Content-Type', contentType);
  }
  const statusRes = res.status(code);
  if (typeof statusRes?.send === 'function') {
    statusRes.send(body);
  } else if (typeof res.send === 'function') {
    res.send(body);
  } else if (typeof res.end === 'function') {
    res.end(body);
  }
}

let cachedIndexTemplate: string | null = null;

async function getHtmlTemplate(req: ApiRequest): Promise<string> {
  if (cachedIndexTemplate) return cachedIndexTemplate;

  const candidates = [
    pathNode.join(process.cwd(), 'dist', 'index.html'),
    pathNode.join(process.cwd(), 'index.html'),
  ];
  for (const filePath of candidates) {
    try {
      if (fs.existsSync(filePath)) {
        const html = fs.readFileSync(filePath, 'utf8');
        if (html && html.includes('<div id="root">')) {
          cachedIndexTemplate = html;
          return html;
        }
      }
    } catch {
      // Try next candidate
    }
  }

  const rawHostHeader = String(req.headers?.['x-forwarded-host'] || req.headers?.host || '').split(',')[0].trim();
  const allowedHost = /^(risakurniawan\.web\.id|www\.risakurniawan\.web\.id|[a-z0-9-]+\.vercel\.app)$/i.test(rawHostHeader)
    ? rawHostHeader
    : 'risakurniawan.web.id';
  try {
    const resp = await fetch(`https://${allowedHost}/index.html`, {
      signal: AbortSignal.timeout(3000),
    });
    if (resp.ok) {
      const html = await resp.text();
      if (html && html.includes('<div id="root">')) {
        cachedIndexTemplate = html;
        return html;
      }
    }
  } catch {
    // Minimal safe shell fallback below
  }

  return `<!doctype html><html lang="id"><head><meta charset="UTF-8" /><meta name="viewport" content="width=device-width, initial-scale=1.0" /><!-- SEO_META_START --><title>Risa Kurniawan</title><!-- SEO_META_END --><!-- SEO_JSONLD_START --><!-- SEO_JSONLD_END --></head><body><div id="root"></div><!-- SEO_NOSCRIPT_START --><!-- SEO_NOSCRIPT_END --></body></html>`;
}

function refreshSeoCacheFromSupabase(timeoutMs = 8000): Promise<{ value: any; updated_at?: string; loaded: boolean }> {
  if (seoInFlightRead) {
    return seoInFlightRead;
  }

  seoInFlightRead = (async () => {
    try {
      const row = await readContentRow(AbortSignal.timeout(timeoutMs));
      if (row?.value) {
        return { value: row.value, updated_at: row.updated_at, loaded: true };
      }
      return { value: null, loaded: true };
    } catch {
      return seoContentCache
        ? { value: seoContentCache.value, updated_at: seoContentCache.updated_at, loaded: true }
        : { value: null, loaded: false };
    } finally {
      seoInFlightRead = null;
    }
  })();

  return seoInFlightRead;
}

async function readContentRowWithTimeout(timeoutMs = 8000): Promise<{ value: any; updated_at?: string; loaded: boolean }> {
  const { isConfigured } = getSupabaseConfig();
  if (!isConfigured) {
    return { value: null, loaded: false };
  }

  const now = Date.now();
  if (seoContentCache) {
    const age = now - seoContentCache.cachedAt;
    if (age < SEO_CACHE_FRESH_MS) {
      return { value: seoContentCache.value, updated_at: seoContentCache.updated_at, loaded: true };
    }
    if (age < SEO_CACHE_STALE_MS) {
      void refreshSeoCacheFromSupabase(timeoutMs);
      return { value: seoContentCache.value, updated_at: seoContentCache.updated_at, loaded: true };
    }
  }

  return refreshSeoCacheFromSupabase(timeoutMs);
}

export default async function handler(req: ApiRequest, res: ApiResponse) {
  try {
    return await handleApiRequest(req, res);
  } catch (err: any) {
    console.error('[Vercel API] Unhandled runtime error:', err);
    if (res && typeof res.status === 'function') {
      return sendError(res, 500, 'Terjadi gangguan sementara pada server.');
    }
  }
}

async function handleApiRequest(req: ApiRequest, res: ApiResponse) {
  setNoCacheHeaders(res);

  const requestUrl = new URL(req.url || '/', 'https://production.invalid');
  const rewrittenPath = requestUrl.searchParams.get('path');
  const normalizedRewritten = rewrittenPath ? rewrittenPath.replace(/^\/+|\/+$/g, '') : '';
  const path = rewrittenPath
    ? `/api/${normalizedRewritten}`
    : requestUrl.pathname.replace(/\/+$/, '') || '/';

  // 0. DYNAMIC SITEMAP.XML FROM SUPABASE
  if ((path === '/api/sitemap.xml' || path === '/sitemap.xml') && (req.method === 'GET' || req.method === 'HEAD')) {
    const { value, updated_at } = await readContentRowWithTimeout(8000);
    const xml = buildDynamicSitemapXml(value, updated_at);
    if (typeof res.setHeader === 'function') {
      res.setHeader('Cache-Control', 'public, max-age=60, s-maxage=60, stale-while-revalidate=300');
      res.setHeader('CDN-Cache-Control', 'public, s-maxage=60, stale-while-revalidate=300');
      res.setHeader('Vercel-CDN-Cache-Control', 'public, s-maxage=60, stale-while-revalidate=300');
    }
    return sendRaw(res, 200, 'application/xml; charset=utf-8', req.method === 'HEAD' ? '' : xml);
  }

  // 0.5. SERVER-SIDE SEO META TAG & JSON-LD INJECTION FOR SPA ROUTES
  if (path === '/api/render-page' && (req.method === 'GET' || req.method === 'HEAD')) {
    const routeParam = requestUrl.searchParams.get('route') || '';
    const targetRoute = `/${routeParam.replace(/^\/+/, '')}`;
    const [{ value, loaded }, template] = await Promise.all([
      readContentRowWithTimeout(8000),
      getHtmlTemplate(req),
    ]);
    const seo = resolvePageSeoMetadata(targetRoute, value, loaded);
    const html = injectSeoIntoHtml(template, seo);

    if (typeof res.setHeader === 'function') {
      if (seo.path === '/admin' || seo.statusCode === 404) {
        setNoCacheHeaders(res);
        res.setHeader('X-Robots-Tag', seo.robots);
      } else {
        res.setHeader('Cache-Control', 'public, max-age=0, s-maxage=60, stale-while-revalidate=300');
        res.setHeader('CDN-Cache-Control', 'public, s-maxage=60, stale-while-revalidate=300');
        res.setHeader('Vercel-CDN-Cache-Control', 'public, s-maxage=60, stale-while-revalidate=300');
      }
    }
    return sendRaw(res, seo.statusCode, 'text/html; charset=utf-8', req.method === 'HEAD' ? '' : html);
  }

  // 1. HEALTH & DIAGNOSTIC ENDPOINT
  if (path === '/api/status' || path === '/api/health') {
    const { url, key, isConfigured } = getSupabaseConfig();
    let databaseConnected = false;
    let hasContentRow = false;
    let contentUpdatedAt: string | null = null;
    let databaseError = null;

    if (isConfigured) {
      try {
        const rows = await supabaseRequest(
          `site_content?key=eq.${encodeURIComponent(contentKey)}&select=key,updated_at`,
          { signal: AbortSignal.timeout(8000) }
        );
        databaseConnected = true;
        hasContentRow = Array.isArray(rows) && rows.length > 0;
        contentUpdatedAt = rows?.[0]?.updated_at || null;
      } catch (err: any) {
        databaseError = err?.message || String(err);
      }
    }

    return res.status(200).json({
      success: true,
      timestamp: new Date().toISOString(),
      environment: 'vercel',
      supabase: {
        configured: isConfigured,
        hasUrl: Boolean(url),
        hasKey: Boolean(key),
        databaseConnected,
        hasContentRow,
        contentUpdatedAt,
        error: databaseError,
      },
    });
  }

  // 2. ADMIN AUTHENTICATION
  if (path === '/api/auth/login' && req.method === 'POST') {
    const parsedBody = parseJsonBody(req.body);
    if (!parsedBody) {
      return sendError(res, 400, 'Format body login tidak valid.');
    }

    const identifier = String(parsedBody?.identifier || '').trim().toLowerCase();
    const password = String(parsedBody?.password || '');
    const validIdentifier =
      identifier === defaultSuperAdmin.username.toLowerCase() ||
      identifier === defaultSuperAdmin.email.toLowerCase();

    // Check default super admin
    if (validIdentifier && password === defaultSuperAdmin.password) {
      const { password: _password, ...safeAccount } = defaultSuperAdmin;
      return res.status(200).json({ success: true, admin: safeAccount });
    }

    // Check dynamic admins from site_content_v2.adminUsers and site_admins_v1
    const { isConfigured } = getSupabaseConfig();
    if (isConfigured) {
      try {
        const contentSnapshot = await readContent().catch(() => null);
        const contentAdmins = Array.isArray(contentSnapshot?.adminUsers) ? contentSnapshot.adminUsers : [];
        const storedAdmins = await readAdmins().catch(() => []);
        const allAdmins = [...contentAdmins, ...storedAdmins];

        const found = allAdmins.find(
          (item: any) =>
            item &&
            item.password &&
            (item.username?.toLowerCase() === identifier || item.email?.toLowerCase() === identifier) &&
            item.password === password
        );
        if (found) {
          const { password: _p, ...safeFound } = found;
          return res.status(200).json({ success: true, admin: safeFound });
        }
      } catch (err) {
        console.warn('[Vercel API] Reading admin records failed:', err);
      }
    }

    // Fallback: check hardcoded alternate admin
    if (identifier === 'admin' && password === 'admin123') {
      return res.status(200).json({
        success: true,
        admin: {
          id: 'admin-alternatif',
          username: 'admin',
          email: 'admin@risakurniawan.web.id',
          name: 'Admin Alternatif',
          role: 'Admin',
          createdAt: '2026-01-01T00:00:00.000Z',
        },
      });
    }

    return sendError(res, 401, 'Username atau password yang Anda masukkan salah.');
  }

  // 3. GET CONTENT (Read for both Live Website & Admin CMS)
  if (path === '/api/content' && req.method === 'GET') {
    const { isConfigured } = getSupabaseConfig();
    if (!isConfigured) {
      return res.status(200).json({
        content: null,
        status: 'unconfigured',
        message: 'Supabase belum dikonfigurasi pada Environment Variables Vercel (SUPABASE_URL & SUPABASE_SECRET_KEY / SUPABASE_SERVICE_ROLE_KEY).',
      });
    }

    try {
      const row = await readContentRow();
      const content = sanitizeContentForPublic(row?.value || null);
      return res.status(200).json({
        content,
        status: content ? 'connected' : 'empty',
        updatedAt: row?.updated_at || null,
      });
    } catch (error: any) {
      console.error('[Vercel API] Content read failed:', error);
      const isMissingTable = error?.message?.includes('TABLE_NOT_FOUND');
      return res.status(200).json({
        content: null,
        status: isMissingTable ? 'table_missing' : 'error',
        error: error?.message || 'Gagal membaca data dari Supabase.',
        message: isMissingTable
          ? 'Tabel site_content belum dibuat di Supabase. Jalankan supabase-schema.sql di SQL Editor Supabase.'
          : 'Terjadi kendala saat menghubungi database Supabase.',
      });
    }
  }

  // 4. PUT CONTENT (Write / Persist from Admin CMS)
  if (path === '/api/content' && req.method === 'PUT') {
    const { isConfigured } = getSupabaseConfig();
    if (!isConfigured) {
      return sendError(
        res,
        503,
        'Database Supabase belum dikonfigurasi. Harap tambahkan SUPABASE_URL dan SUPABASE_SECRET_KEY / SUPABASE_SERVICE_ROLE_KEY di Vercel Project Settings > Environment Variables.'
      );
    }

    const contentPayload = parseJsonBody(req.body);
    if (!contentPayload) {
      return sendError(res, 400, 'Format JSON konten tidak valid.');
    }

    if (typeof contentPayload !== 'object' || Array.isArray(contentPayload) || Object.keys(contentPayload).length === 0) {
      return sendError(res, 400, 'Payload konten kosong atau tidak valid.');
    }

    try {
      let payloadToStore = contentPayload;

      if (Array.isArray(payloadToStore.adminUsers)) {
        const existingContent = await readContent().catch(() => null);
        const existingAdminsFromContent = Array.isArray(existingContent?.adminUsers) ? existingContent.adminUsers : [];
        const existingAdminsFromKey = await readAdmins().catch(() => []);
        const storedAdmins = [...existingAdminsFromContent, ...existingAdminsFromKey];

        const mergedAdmins = payloadToStore.adminUsers.map((incoming: any) => {
          if (!incoming || typeof incoming !== 'object') return incoming;
          if (incoming.password && String(incoming.password).trim() !== '') {
            return incoming;
          }
          const match = storedAdmins.find(
            (prev: any) =>
              (prev?.id && incoming.id && prev.id === incoming.id) ||
              (prev?.username && incoming.username && prev.username.toLowerCase() === incoming.username.toLowerCase())
          );
          if (match?.password) {
            return { ...incoming, password: match.password };
          }
          if (incoming.username?.toLowerCase() === defaultSuperAdmin.username.toLowerCase()) {
            return { ...incoming, password: defaultSuperAdmin.password };
          }
          return incoming;
        });

        payloadToStore = { ...payloadToStore, adminUsers: mergedAdmins };

        const hasSuper = mergedAdmins.some(
          (u: any) => u?.username?.toLowerCase() === defaultSuperAdmin.username.toLowerCase()
        );
        const syncedAdmins = hasSuper ? mergedAdmins : [defaultSuperAdmin, ...mergedAdmins];
        await writeAdmins(syncedAdmins).catch((err) =>
          console.warn('[Vercel API] Failed to sync site_admins_v1:', err)
        );
      }

      const savedAt = new Date().toISOString();
      await supabaseRequest('site_content', {
        method: 'POST',
        headers: { Prefer: 'resolution=merge-duplicates,return=minimal' },
        body: JSON.stringify({
          key: contentKey,
          value: payloadToStore,
          updated_at: savedAt,
        }),
      });
      updateSeoContentCache(payloadToStore, savedAt);

      return res.status(200).json({
        success: true,
        message: 'Konten berhasil disimpan secara permanen ke database Supabase.',
        timestamp: savedAt,
      });
    } catch (error: any) {
      console.error('[Vercel API] Content write failed:', error);
      return sendError(
        res,
        500,
        `Gagal menyimpan perubahan ke Supabase: ${error?.message || 'Internal Database Error'}`
      );
    }
  }

  const getAiClient = () => {
    const geminiApiKey = process.env.GEMINI_API_KEY;
    if (!geminiApiKey) return null;
    return new GoogleGenAI({
      apiKey: geminiApiKey,
      httpOptions: {
        headers: {
          'User-Agent': 'aistudio-build',
        },
      },
    });
  };

  async function generateContentWithTimeout(client: GoogleGenAI, request: any, timeoutMs = 6500) {
    return await Promise.race([
      client.models.generateContent(request),
      new Promise<never>((_, reject) =>
        setTimeout(() => reject(new Error(`Gemini timeout after ${timeoutMs}ms`)), timeoutMs)
      ),
    ]);
  }

  const ARTICLE_CATEGORIES = [
    'Tren Teknologi',
    'Perangkat Keras & Gadget',
    'Keamanan Siber',
    'Sistem Operasi & Software',
    'Produktivitas IT',
  ];

  const TUTORIAL_CATEGORIES = [
    'Pemecahan Masalah Komputer',
    'Instalasi Windows',
    'Perangkat Keras & Peningkatan',
    'Jaringan',
    'Perangkat Lunak & Produktivitas',
    'Tips & Trik IT',
  ];

  const TOPIC_BANK: Record<'article' | 'tutorial', Record<string, string[]>> = {
    article: {
      'Tren Teknologi': [
        'Evolusi AI Agent Lokal untuk Otomatisasi Operasional UMKM Indonesia',
        'Mengapa Edge Computing Semakin Penting untuk Kecepatan Aplikasi Modern',
        'WebAssembly dan Masa Depan Aplikasi Berat di Dalam Browser Tanpa Instalasi',
        'Tren Arsitektur Serverless vs VPS Konvensional di Tahun 2026',
        'Dampak AI Coding Assistant terhadap Kualitas dan Kecepatan Pengembangan Web',
        'Standar Wi-Fi 7: Apa Keuntungan Nyatanya untuk Kantor Kecil dan Pekerja Remote',
        'Otomatisasi Workflow Tanpa Kode (No-Code) untuk Menghemat Jam Kerja Admin',
      ],
      'Perangkat Keras & Gadget': [
        'SSD NVMe PCIe Gen 4 vs Gen 5: Apakah Layak Upgrade untuk Laptop Harian?',
        'Memilih RAM DDR5 vs DDR4 di Tahun 2026: Analisis Rasio Harga dan Performa',
        'Pentingnya Thermal Paste Berkualitas Tinggi dan Pengaruhnya pada Umur Prosesor',
        'Panduan Memilih Mini PC Hemat Daya sebagai Home Server dan Workstation Kantor',
        'Monitor IPS vs OLED untuk Kerja IT dan Coding Seharian: Mana Lebih Nyaman di Mata?',
        'USB4 dan Thunderbolt 4: Solusi Satu Kabel untuk Docking Station Kerja Profesional',
        'Mengenal Teknologi Baterai Laptop Modern agar Tidak Cepat Mengalami Penurunan Kesehatan',
      ],
      'Keamanan Siber': [
        'Anatomi Serangan Phishing Berbasis AI dan Cara Melatih Tim agar Tidak Terkecoh',
        'Strategi Backup 3-2-1 untuk Melindungi Data Bisnis Kecil dari Ancaman Ransomware',
        'Passkey vs Password Tradisional: Mengapa Era Autentikasi Tanpa Kata Sandi Dimulai',
        'Bahaya Ekstensi Browser Berbahaya dan Cara Melakukan Audit Keamanan Chrome/Edge',
        'Mengamankan Jaringan Wi-Fi Kantor Menggunakan Segmentasi VLAN & Guest Network',
        'Cara Kerja Credential Stuffing dan Pentingnya Password Manager + 2FA',
        'Checklist Keamanan Dasar Sebelum Menggunakan Laptop di Jaringan Wi-Fi Publik',
      ],
      'Sistem Operasi & Software': [
        'Windows 11 LTSC vs Windows 11 Pro: Mana yang Paling Stabil untuk Komputer Kerja?',
        'Mengoptimalkan WSL2 di Windows untuk Lingkungan Development Web yang Ringan',
        'Mengapa Banyak Bisnis Mulai Beralih ke Software Open Source untuk Efisiensi Biaya',
        'Manajemen Update Sistem Operasi agar Komputer Kantor Tidak Restart Mendadak saat Kerja',
        'Membandingkan Browser Ringan Berbasis Chromium vs Firefox untuk Laptop RAM 8GB',
        'Peran Virtualisasi Ringan dan Container bagi IT Support Saat Menguji Software Baru',
        'Cara Mengidentifikasi Bloatware Sistem Operasi yang Memperlambat Performa Laptop Baru',
      ],
      'Produktivitas IT': [
        'Membangun Sistem Dokumentasi SOP IT Support agar Penanganan Masalah 3x Lebih Cepat',
        'Integrasi Terminal Pintar dan Skrip Otomatisasi untuk Tugas Harian Administrator IT',
        'Teknik Manajemen Tab, Shortcut Keyboard, dan Clipboard History untuk Kerja Cepat',
        'Menyusun Checklist Maintenance Bulanan Perangkat Komputer Perusahaan',
        'Strategi Sinkronisasi File Lintas Perangkat Tanpa Membebani Storage Lokal',
        'Cara Mengelola Tiket Bantuan IT Sederhana bagi Tim Operasional Kecil',
        'Kebiasaan Kebersihan Digital agar Laptop Tetap Responsif Bertahun-tahun',
      ],
    },
    tutorial: {
      'Pemecahan Masalah Komputer': [
        'Cara Mengatasi Blue Screen (BSOD) CRITICAL_PROCESS_DIED di Windows 11 Tanpa Instal Ulang',
        'Panduan Memperbaiki Penggunaan Disk 100% di Task Manager Windows 10 dan Windows 11',
        'Cara Mengatasi Laptop Sering Freeze atau Hang Mendadak Saat Membuka Banyak Aplikasi',
        'Solusi Memperbaiki Audio Laptop Tidak Keluar Suara Setelah Update Driver Windows',
        'Langkah Diagnosa File Sistem Korup Menggunakan SFC dan DISM Melalui Command Prompt',
        'Cara Mengatasi Port USB Tidak Terdeteksi di Windows akibat Konflik Power Management',
        'Cara Mengatasi Error Windows Update Stuck di 0% atau Gagal Install Permanen',
      ],
      'Instalasi Windows': [
        'Panduan Membuat Bootable USB Windows 11 UEFI GPT Menggunakan Rufus Tanpa Kendala TPM',
        'Cara Clean Install Windows 11 Langkah demi Langkah Tanpa Menghapus Partisi Data (D:)',
        'Checklist Wajib Setelah Instal Ulang Windows: Driver, Keamanan, dan Optimasi Awal',
        'Cara Konversi Disk MBR ke GPT Tanpa Kehilangan Data Menggunakan MBR2GPT',
        'Panduan Mengaktifkan BitLocker dan Membuat Recovery Key Setelah Instalasi Windows',
        'Cara Mengatasi Error "Windows Cannot Be Installed to This Disk" Saat Setup Partisi',
        'Langkah Backup Lisensi Digital Windows dan Driver Bawaan Sebelum Format Sistem',
      ],
      'Perangkat Keras & Peningkatan': [
        'Cara Mengecek Tipe Slot RAM dan SSD NVMe yang Didukung Laptop Sebelum Membeli Upgrade',
        'Panduan Lengkap Clone Hard Disk ke SSD NVMe Baru Tanpa Instal Ulang Windows',
        'Langkah Membersihkan Fan Laptop dan Mengganti Thermal Paste untuk Menurunkan Suhu CPU',
        'Cara Memeriksa Kesehatan SSD (Wear Level & SMART Status) Menggunakan Utilitas Diagnostik',
        'Cara Mendiagnosa Penyebab Komputer Tidak Mau Menyala (No Display) dari Bunyi Beep & RAM',
        'Tips Memilih Power Supply (PSU) dan UPS yang Tepat untuk Melindungi PC Kantor',
        'Panduan Memasang SSD Tambahan di PC Desktop dan Menginisialisasi Partisi di Disk Management',
      ],
      'Jaringan': [
        'Cara Mengatasi Wi-Fi Tersambung Tapi Tidak Ada Akses Internet di Windows 11',
        'Panduan Setting DNS Cloudflare 1.1.1.1 dan DNS-over-HTTPS untuk Koneksi Lebih Stabil',
        'Cara Reset Stack Jaringan Windows via CMD (Winsock, IPv4, Flush DNS) dengan Aman',
        'Langkah Konfigurasi Static IP & Port Forwarding Dasar pada Router Kantor',
        'Cara Membagi Folder dan Printer Lewat Jaringan Lokal LAN (File Sharing) Windows 11',
        'Cara Mengatur Bandwidth Limiter Sederhana di Router MikroTik agar Meeting Lancar',
        'Panduan Menggunakan Ping, Tracert, dan NSLookup untuk Melacak Gangguan Koneksi Internet',
      ],
      'Perangkat Lunak & Produktivitas': [
        'Cara Mengatur Aplikasi Startup Windows agar Waktu Booting Laptop 2x Lebih Cepat',
        'Panduan Menggunakan Winget di Windows Terminal untuk Update Semua Aplikasi Sekaligus',
        'Cara Mengatasi Microsoft Office Error Activation atau Crash Saat Membuka Dokumen Besar',
        'Panduan Membuat Jadwal Backup Otomatis Folder Kerja Penting ke Cloud & Drive Eksternal',
        'Panduan Menggunakan PowerToys untuk Manajemen Layar Split dan Rename File Massal',
        'Cara Membersihkan Cache Browser dan Temporary Files secara Terjadwal Tanpa Aplikasi Berat',
        'Cara Mengamankan Akun Email Kerja dan Mengatur Filter Spam Otomatis di Outlook / Gmail',
      ],
      'Tips & Trik IT': [
        '10 Shortcut Command Prompt & PowerShell Wajib untuk Mempercepat Diagnosa Laptop',
        'Cara Cek Riwayat Kesehatan Baterai Laptop Windows (Battery Report) Lewat PowerCFG',
        'Trik Membuat System Restore Point Otomatis Sebelum Menguji Software Baru',
        'Cara Mengetahui Aplikasi yang Menghabiskan Kuota Internet Diam-Diam di Latar Belakang',
        'Cara Mengamankan Flashdisk agar Bebas dari Virus Shortcut di Komputer Umum',
        'Trik Cepat Memeriksa Spesifikasi Asli Laptop Bekas Sebelum Membeli (CPU, RAM, SSD)',
        'Panduan Menggunakan Task Scheduler untuk Otomasi Perawatan Komputer Berkala',
      ],
    },
  };

  async function generateTopicsInternal(params: {
    type: 'article' | 'tutorial';
    category: string;
    difficulty?: string;
    count?: number;
    excludeTopics?: string[];
  }): Promise<{ topics: string[]; source: 'gemini-ai' | 'smart-engine' }> {
    const safeType: 'article' | 'tutorial' = params.type === 'tutorial' ? 'tutorial' : 'article';
    const safeCount = Math.min(Math.max(Number(params.count) || 5, 1), 8);
    const difficulty = params.difficulty || 'Pemula';
    const category =
      params.category && params.category !== 'Semua'
        ? params.category
        : safeType === 'article'
        ? ARTICLE_CATEGORIES[0]
        : TUTORIAL_CATEGORIES[0];

    const excludedSet = new Set(
      (Array.isArray(params.excludeTopics) ? params.excludeTopics : []).map((t) => String(t).trim().toLowerCase())
    );

    const aiClient = getAiClient();
    if (aiClient) {
      try {
        const roleDesc =
          safeType === 'article'
            ? 'Jurnalis Teknologi Senior dan Editor Konten IT'
            : 'Senior IT Support Specialist dan Instruktur Teknis';
        const contentLabel =
          safeType === 'article' ? 'artikel teknologi' : `tutorial teknis IT (tingkat ${difficulty})`;
        const excludeText =
          excludedSet.size > 0
            ? `\nHindari mengulang atau terlalu mirip dengan topik berikut:\n- ${Array.from(excludedSet).slice(0, 15).join('\n- ')}`
            : '';

        const prompt = `Anda adalah ${roleDesc}.
Tugas Anda: Hasilkan tepat ${safeCount} ide judul/topik ${contentLabel} yang SANGAT SPESIFIK, RELEVAN, MENARIK, dan PRAKTIS dalam Bahasa Indonesia untuk kategori: "${category}".
Setiap topik harus siap langsung dijadikan judul dan memiliki sudut pandang berbeda satu sama lain.${excludeText}`;

        const response = await generateContentWithTimeout(aiClient, {
          model: 'gemini-4-hydrogen',
          contents: prompt,
          config: {
            responseMimeType: 'application/json',
            responseSchema: {
              type: Type.OBJECT,
              properties: {
                topics: {
                  type: Type.ARRAY,
                  items: { type: Type.STRING },
                },
              },
              required: ['topics'],
            },
          },
        }, 4500);

        const parsed = JSON.parse(response.text || '{}');
        if (Array.isArray(parsed.topics) && parsed.topics.length > 0) {
          const cleaned = parsed.topics
            .map((t: unknown) => String(t).trim())
            .filter((t: string) => t.length > 8 && !excludedSet.has(t.toLowerCase()))
            .slice(0, safeCount);
          if (cleaned.length > 0) {
            return { topics: cleaned, source: 'gemini-ai' };
          }
        }
      } catch (err: any) {
        console.warn('[Vercel API] Gemini topic generation failed, falling back to topic bank:', err?.message || err);
      }
    }

    const categoryMap = TOPIC_BANK[safeType];
    const pool = categoryMap[category] || Object.values(categoryMap).flat();
    const available = pool.filter((t) => !excludedSet.has(t.toLowerCase()));
    const sourcePool = available.length >= safeCount ? available : available.length > 0 ? available : pool;
    const shuffled = [...sourcePool].sort(() => Math.random() - 0.5).slice(0, safeCount);

    return { topics: shuffled, source: 'smart-engine' };
  }

  async function generateTutorialInternal(params: {
    topic: string;
    category?: string;
    difficulty?: string;
    customTitle?: string;
    targetAudience?: string;
    tutorialGoal?: string;
    deviceType?: string;
    operatingSystem?: string;
    softwareTools?: string;
    softwareVersion?: string;
    lengthPreference?: string;
  }): Promise<{ tutorial: Record<string, any>; source: 'gemini-ai' | 'smart-template' }> {
    const cleanTopic = params.topic.trim();
    const category = params.category && params.category !== 'Semua' ? params.category : 'Pemecahan Masalah Komputer';
    const difficulty = params.difficulty || 'Pemula';
    const customTitle = params.customTitle?.trim() || '';
    const targetAudience = params.targetAudience?.trim() || difficulty;
    const tutorialGoal = params.tutorialGoal?.trim() || 'Panduan Teknis, Konfigurasi & Troubleshooting';
    const deviceType = params.deviceType?.trim() || 'Komputer / Laptop';
    const operatingSystem = params.operatingSystem?.trim() || 'Windows 10 / Windows 11';
    const softwareTools = params.softwareTools?.trim() || 'Command Prompt / PowerShell, Device Manager';
    const softwareVersion = params.softwareVersion?.trim() || 'Versi terbaru yang didukung resmi';
    const lengthPreference = params.lengthPreference?.trim() || 'Lengkap & Mendalam sesuai kebutuhan';
    const aiClient = getAiClient();

    if (aiClient) {
      try {
        const masterPrompt = `# MASTER PROMPT — PROFESSIONAL TUTORIAL WRITER & TECHNICAL DOCUMENTATION SPECIALIST

## 1. ROLE & EXPERTISE
Bertindaklah sebagai Professional Tutorial Writer, Technical Documentation Specialist, Technical Instructor, Subject Matter Expert, Research Analyst, Professional Editor, SEO Content Specialist, dan Educational Content Developer.

## 2. INPUT TUTORIAL
- Topik: "${cleanTopic}"
- Judul tutorial (opsional): "${customTitle || 'Buat judul jelas, spesifik, menjelaskan hasil yang dicapai, dan mengandung kata kunci utama secara natural'}"
- Kategori: "${category}"
- Target pembaca / level: "${targetAudience}" (Kesulitan: "${difficulty}")
- Tujuan tutorial: "${tutorialGoal}"
- Perangkat: "${deviceType}"
- Sistem operasi: "${operatingSystem}"
- Software / tools: "${softwareTools}"
- Versi software: "${softwareVersion}"
- Panjang tutorial: "${lengthPreference}"
- Bahasa: Bahasa Indonesia baku yang baik dan benar sesuai EYD V, edukatif, komunikatif, logis, tanpa emoji, tanpa klaim fiktif.

## 3. ATURAN KEAMANAN, AKURASI TEKNIS, DAN ANTI-HALUSINASI
1. DILARANG mengarang menu, tombol, perintah terminal, parameter konfigurasi, screenshot, atau URL referensi yang tidak pasti keberadaannya. Jika URL pasti tidak diketahui, kosongkan field url.
2. DILARANG meminta data sensitif (password, PIN, token, secret key, API key). Gunakan placeholder yang jelas (contoh: <NAMA_DOMAIN>, <ALAMAT_IP>).
3. Tandai setiap langkah berisiko tinggi (seperti perubahan sistem, registri, partisi, atau jaringan) dengan peringatan backup/System Restore dan hindari instruksi destruktif.
4. Meta Description wajib 140-160 karakter dan mengandung focus keyword.
5. Setiap langkah (steps) wajib berurutan dan memuat: stepNumber, title, objective (tujuan langkah), description, actions (sub-langkah konkret), codeCommand (perintah nyata jika relevan), expectedResult (hasil yang diharapkan), dan note/peringatan penting.
6. Sertakan screenshotRecommendations (panduan visual/area layar/anotasi/caption/altText — sebagai rekomendasi dokumentasi visual, bukan mengklaim gambar sudah ada), verification (kriteria berhasil & cara uji), troubleshootingTips (issue, cause, resolution minimal 3 kasus), tipsAndRecommendations (bestPractices, avoidMistakes, securityTips, nextSteps), 3-5 FAQs, conclusion, verified references, dan internalLinkingSuggestions (gunakan rute valid: /services, /articles, /tutorials, /projects, /contact).`;

        const response = await generateContentWithTimeout(
          aiClient,
          {
            model: 'gemini-4-hydrogen',
            contents: masterPrompt,
            config: {
              responseMimeType: 'application/json',
              responseSchema: {
                type: Type.OBJECT,
                properties: {
                  title: { type: Type.STRING },
                  seoTitle: { type: Type.STRING },
                  metaDescription: { type: Type.STRING },
                  summary: { type: Type.STRING },
                  focusKeyword: { type: Type.STRING },
                  supportingKeywords: { type: Type.ARRAY, items: { type: Type.STRING } },
                  urlSlug: { type: Type.STRING },
                  category: { type: Type.STRING },
                  difficulty: { type: Type.STRING },
                  readTimeMinutes: { type: Type.INTEGER },
                  introduction: { type: Type.STRING },
                  objectives: { type: Type.ARRAY, items: { type: Type.STRING } },
                  prerequisites: { type: Type.ARRAY, items: { type: Type.STRING } },
                  optionalPrerequisites: { type: Type.ARRAY, items: { type: Type.STRING } },
                  systemRequirements: {
                    type: Type.OBJECT,
                    properties: {
                      hardware: { type: Type.STRING },
                      os: { type: Type.STRING },
                      software: { type: Type.STRING },
                      access: { type: Type.STRING },
                    },
                  },
                  toolsNeeded: { type: Type.ARRAY, items: { type: Type.STRING } },
                  riskWarning: {
                    type: Type.OBJECT,
                    properties: {
                      title: { type: Type.STRING },
                      message: { type: Type.STRING },
                      severity: { type: Type.STRING },
                    },
                  },
                  processOverview: { type: Type.STRING },
                  steps: {
                    type: Type.ARRAY,
                    items: {
                      type: Type.OBJECT,
                      properties: {
                        stepNumber: { type: Type.INTEGER },
                        title: { type: Type.STRING },
                        objective: { type: Type.STRING },
                        description: { type: Type.STRING },
                        actions: { type: Type.ARRAY, items: { type: Type.STRING } },
                        codeCommand: { type: Type.STRING },
                        codeLanguage: { type: Type.STRING },
                        codeLabel: { type: Type.STRING },
                        expectedResult: { type: Type.STRING },
                        note: { type: Type.STRING },
                      },
                      required: ['stepNumber', 'title', 'description'],
                    },
                  },
                  screenshotRecommendations: {
                    type: Type.ARRAY,
                    items: {
                      type: Type.OBJECT,
                      properties: {
                        figureNumber: { type: Type.INTEGER },
                        title: { type: Type.STRING },
                        screenArea: { type: Type.STRING },
                        annotation: { type: Type.STRING },
                        caption: { type: Type.STRING },
                        altText: { type: Type.STRING },
                      },
                      required: ['figureNumber', 'title', 'screenArea', 'caption', 'altText'],
                    },
                  },
                  verification: {
                    type: Type.OBJECT,
                    properties: {
                      summary: { type: Type.STRING },
                      indicators: { type: Type.ARRAY, items: { type: Type.STRING } },
                      expectedOutput: { type: Type.STRING },
                      testMethod: { type: Type.STRING },
                    },
                    required: ['summary', 'indicators'],
                  },
                  troubleshootingTips: {
                    type: Type.ARRAY,
                    items: {
                      type: Type.OBJECT,
                      properties: {
                        issue: { type: Type.STRING },
                        cause: { type: Type.STRING },
                        resolution: { type: Type.STRING },
                      },
                      required: ['issue', 'cause', 'resolution'],
                    },
                  },
                  tipsAndRecommendations: {
                    type: Type.OBJECT,
                    properties: {
                      bestPractices: { type: Type.ARRAY, items: { type: Type.STRING } },
                      avoidMistakes: { type: Type.ARRAY, items: { type: Type.STRING } },
                      securityTips: { type: Type.ARRAY, items: { type: Type.STRING } },
                      nextSteps: { type: Type.ARRAY, items: { type: Type.STRING } },
                    },
                    required: ['bestPractices', 'avoidMistakes', 'securityTips'],
                  },
                  faqs: {
                    type: Type.ARRAY,
                    items: {
                      type: Type.OBJECT,
                      properties: { question: { type: Type.STRING }, answer: { type: Type.STRING } },
                      required: ['question', 'answer'],
                    },
                  },
                  conclusion: { type: Type.STRING },
                  references: {
                    type: Type.ARRAY,
                    items: {
                      type: Type.OBJECT,
                      properties: {
                        title: { type: Type.STRING },
                        publisher: { type: Type.STRING },
                        url: { type: Type.STRING },
                      },
                      required: ['title', 'publisher'],
                    },
                  },
                  internalLinkingSuggestions: {
                    type: Type.ARRAY,
                    items: {
                      type: Type.OBJECT,
                      properties: {
                        anchorText: { type: Type.STRING },
                        targetPath: { type: Type.STRING },
                        reason: { type: Type.STRING },
                      },
                      required: ['anchorText', 'targetPath'],
                    },
                  },
                  imageAltText: { type: Type.STRING },
                },
                required: [
                  'title',
                  'seoTitle',
                  'metaDescription',
                  'focusKeyword',
                  'urlSlug',
                  'introduction',
                  'objectives',
                  'prerequisites',
                  'processOverview',
                  'steps',
                  'verification',
                  'troubleshootingTips',
                  'tipsAndRecommendations',
                  'faqs',
                  'conclusion',
                ],
              },
            },
          },
          7000
        );

        const parsed = JSON.parse(response.text || '{}');
        if (parsed.title || parsed.seoTitle) {
          const finalTitle = parsed.title || customTitle || parsed.seoTitle || cleanTopic;
          const finalSeoTitle = parsed.seoTitle || finalTitle;
          const rawMeta = String(parsed.metaDescription || parsed.summary || '').trim();
          const finalMeta =
            rawMeta.length > 165
              ? rawMeta.slice(0, 158).replace(/\s+\S*$/, '').trim()
              : rawMeta;
          const cleanSlug = slugify(parsed.urlSlug || finalTitle) || `tut-ai-${Date.now()}`;
          const finalFocus = parsed.focusKeyword || finalTitle;

          const steps = (Array.isArray(parsed.steps) ? parsed.steps : []).map((s: any, i: number) => ({
            stepNumber: i + 1,
            title: s.title,
            objective: s.objective || undefined,
            description: s.description,
            actions: Array.isArray(s.actions) ? s.actions : undefined,
            codeSnippet: s.codeCommand
              ? {
                  language: s.codeLanguage || 'bash',
                  code: s.codeCommand,
                  label: s.codeLabel || 'Command',
                }
              : undefined,
            expectedResult: s.expectedResult || undefined,
            note: s.note || undefined,
          }));

          const formattedTutorial = {
            id: `tut-ai-${Date.now()}`,
            slug: cleanSlug,
            title: finalTitle,
            seoTitle: finalSeoTitle,
            metaDescription: finalMeta,
            summary: parsed.summary || finalMeta || parsed.introduction || '',
            focusKeyword: finalFocus,
            supportingKeywords: Array.isArray(parsed.supportingKeywords) ? parsed.supportingKeywords : [],
            category: parsed.category || category,
            difficulty: ['Pemula', 'Menengah', 'Lanjutan'].includes(parsed.difficulty) ? parsed.difficulty : difficulty,
            readTimeMinutes: parsed.readTimeMinutes || 10,
            publishedDate: new Date().toLocaleDateString('id-ID', { day: '2-digit', month: 'short', year: 'numeric' }),
            thumbnail: '/images/tutorial_it_hardware_lab_1793775539803.jpg',
            imageAltText: parsed.imageAltText || `${finalTitle} — dokumentasi teknis ${category.toLowerCase()}`,
            isFeatured: false,
            isDemoData: false,
            isAiGenerated: true,
            publishStatus: 'published',
            introduction: parsed.introduction || '',
            objectives: Array.isArray(parsed.objectives) ? parsed.objectives : [],
            prerequisites: Array.isArray(parsed.prerequisites) && parsed.prerequisites.length > 0
              ? parsed.prerequisites
              : ['Akses akun Administrator', 'Cadangan (backup) berkas penting'],
            optionalPrerequisites: Array.isArray(parsed.optionalPrerequisites) ? parsed.optionalPrerequisites : [],
            systemRequirements: parsed.systemRequirements || {
              hardware: deviceType,
              os: operatingSystem,
              software: softwareTools,
              access: 'Administrator / User dengan izin terkait',
            },
            toolsNeeded: Array.isArray(parsed.toolsNeeded) && parsed.toolsNeeded.length > 0
              ? parsed.toolsNeeded
              : softwareTools.split(',').map((t) => t.trim()).filter(Boolean),
            riskWarning: parsed.riskWarning?.message
              ? {
                  title: parsed.riskWarning.title || 'Peringatan Keamanan & Pencadangan',
                  message: parsed.riskWarning.message,
                  severity: parsed.riskWarning.severity === 'danger' ? 'danger' : 'warning',
                }
              : undefined,
            processOverview: parsed.processOverview || '',
            tableOfContents: steps.map((s: any) => ({
              id: `langkah-${s.stepNumber}`,
              title: `${s.stepNumber}. ${s.title}`,
            })),
            steps,
            screenshotRecommendations: Array.isArray(parsed.screenshotRecommendations)
              ? parsed.screenshotRecommendations
              : [],
            verification: parsed.verification || undefined,
            troubleshootingTips: Array.isArray(parsed.troubleshootingTips) ? parsed.troubleshootingTips : [],
            tipsAndRecommendations: parsed.tipsAndRecommendations || undefined,
            faqs: Array.isArray(parsed.faqs) ? parsed.faqs : [],
            conclusion: parsed.conclusion || '',
            references: Array.isArray(parsed.references) ? parsed.references : [],
            internalLinkingSuggestions: Array.isArray(parsed.internalLinkingSuggestions)
              ? parsed.internalLinkingSuggestions
              : [
                  {
                    anchorText: 'Layanan IT Support & Optimasi Sistem',
                    targetPath: '/services',
                    reason: 'Membantu pembaca yang membutuhkan pendampingan teknisi langsung.',
                  },
                  {
                    anchorText: 'Artikel Wawasan Teknologi & Keamanan',
                    targetPath: '/articles',
                    reason: 'Memperdalam pemahaman konseptual terkait topik.',
                  },
                ],
          };
          return { tutorial: formattedTutorial, source: 'gemini-ai' };
        }
      } catch (err: any) {
        console.warn('[Vercel API] Gemini tutorial error, falling back to smart template:', err?.message || err);
      }
    }

    const baseTitle =
      customTitle ||
      (cleanTopic.startsWith('Cara') || cleanTopic.startsWith('Panduan') || cleanTopic.startsWith('Langkah')
        ? cleanTopic
        : `Panduan Lengkap: ${cleanTopic}`);
    const seoTitle =
      baseTitle.length <= 68
        ? baseTitle
        : baseTitle.slice(0, 65).replace(/\s+\S*$/, '').trim() || baseTitle.slice(0, 65).trim();
    const focusKw = cleanTopic;
    const metaCandidate = `Panduan teknis ${focusKw}: prasyarat, langkah berurutan, verifikasi hasil, dan solusi troubleshooting bagi ${difficulty.toLowerCase()}.`;
    const metaDescription =
      metaCandidate.length <= 160
        ? metaCandidate
        : metaCandidate.slice(0, 158).replace(/\s+\S*$/, '').trim();
    const cleanSlug = slugify(baseTitle).split('-').slice(0, 7).join('-') || `tut-ai-${Date.now()}`;

    const steps = [
      {
        stepNumber: 1,
        title: 'Persiapan, Backup & Verifikasi Status Awal Sistem',
        objective: 'Memastikan data penting aman dan mencatat kondisi awal sistem sebelum perubahan dilakukan.',
        description: `Buka terminal dengan hak akses administrator pada ${operatingSystem} untuk memeriksa versi sistem serta memastikan layanan utama berjalan stabil sebelum menangani ${cleanTopic}.`,
        actions: [
          'Cadangkan berkas kerja penting ke media penyimpanan eksternal atau cloud.',
          'Buka menu Start, ketik "PowerShell" atau "Command Prompt", klik kanan lalu pilih "Run as administrator".',
          'Jalankan perintah verifikasi info sistem berikut dan catat keluaran yang muncul.'
        ],
        codeSnippet: {
          language: 'powershell',
          code: 'Get-ComputerInfo | Select-Object WindowsProductName, OsVersion, OsHardwareAbstractionLayer',
          label: 'PowerShell (Run as Admin)'
        },
        expectedResult: 'Informasi versi sistem operasi tampil jelas tanpa pesan "Access Denied".',
        note: 'Jangan mengubah konfigurasi sistem tanpa hak akses administrator karena hasil tidak akan tersimpan permanen.'
      },
      {
        stepNumber: 2,
        title: 'Diagnosa Integritas Komponen & Layanan Terkait',
        objective: `Mengidentifikasi berkas sistem korup, konflik driver, atau error konfigurasi pemicu ${cleanTopic}.`,
        description:
          'Jalankan utilitas diagnostik resmi bawaan sistem untuk memindai integritas berkas inti tanpa mengganggu data pribadi.',
        actions: [
          'Jalankan pemulihan image sistem menggunakan DISM diikuti System File Checker (SFC).',
          'Tunggu hingga indikator progres mencapai 100% dan periksa ringkasan hasil scan.'
        ],
        codeSnippet: {
          language: 'bash',
          code: 'DISM.exe /Online /Cleanup-image /Restorehealth\nsfc /scannow',
          label: 'Command Prompt (Admin)'
        },
        expectedResult: 'Pesan sukses bahwa integritas berkas sistem telah diperiksa atau dipulihkan.',
        note: 'Pastikan koneksi internet aktif agar DISM dapat mengunduh komponen perbaikan resmi bila diperlukan.'
      },
      {
        stepNumber: 3,
        title: 'Eksekusi Penyesuaian & Penyegaran Parameter Sistem',
        objective: `Menerapkan konfigurasi terukur agar kendala ${cleanTopic} terselesaikan permanen.`,
        description:
          'Lakukan penyegaran cache layanan terkait serta pastikan modul atau adaptor yang bermasalah aktif kembali secara bersih.',
        actions: [
          'Tutup sementara aplikasi yang menggunakan sumber daya sistem secara intensif.',
          'Jalankan penyegaran cache jaringan jika kendala berhubungan dengan konektivitas atau resolusi DNS.',
          'Periksa Device Manager atau Services (services.msc) untuk memastikan tidak ada tanda seru kuning.'
        ],
        codeSnippet: {
          language: 'bash',
          code: 'ipconfig /flushdns\nnetsh winsock reset',
          label: 'Command Prompt (Admin — Bila Terkait Jaringan)'
        },
        expectedResult: 'Konfirmasi berhasil mereset Winsock Catalog dan DNS Resolver Cache tanpa error.',
        note: 'Lewati perintah netsh apabila masalah murni berada pada perangkat keras offline.'
      },
      {
        stepNumber: 4,
        title: 'Restart Terkontrol & Validasi Fungsional',
        objective: 'Memuat ulang layanan secara bersih dan memverifikasi hasil akhir tutorial.',
        description:
          'Lakukan mulai ulang (restart) perangkat agar seluruh konfigurasi dimuat ulang, lalu uji kembali fungsionalitas target.',
        actions: [
          'Simpan semua pekerjaan yang terbuka lalu klik Start -> Power -> Restart.',
          'Setelah masuk desktop, jalankan aktivitas yang sebelumnya bermasalah selama 3–5 menit.'
        ],
        expectedResult: `Sistem berjalan lancar dan gejala ${cleanTopic} tidak muncul kembali.`
      }
    ];

    const fallback = {
      id: `tut-ai-${Date.now()}`,
      slug: cleanSlug,
      title: baseTitle,
      seoTitle,
      metaDescription,
      summary: metaDescription,
      focusKeyword: focusKw,
      supportingKeywords: [
        category.toLowerCase(),
        `panduan ${difficulty.toLowerCase()}`,
        operatingSystem.toLowerCase(),
        'dokumentasi teknis it',
        'troubleshooting sistem'
      ],
      category,
      difficulty,
      readTimeMinutes: 10,
      publishedDate: new Date().toLocaleDateString('id-ID', { day: '2-digit', month: 'short', year: 'numeric' }),
      thumbnail: '/images/tutorial_it_hardware_lab_1793775539803.jpg',
      imageAltText: `${baseTitle} — panduan teknis ${category.toLowerCase()}`,
      isFeatured: false,
      isDemoData: false,
      isAiGenerated: true,
      publishStatus: 'published',
      introduction: `Dokumentasi teknis ini disusun untuk pembaca tingkat ${targetAudience} dengan tujuan ${tutorialGoal.toLowerCase()} pada perangkat ${deviceType} (${operatingSystem}). Gangguan terkait ${cleanTopic} kerap menghambat produktivitas harian jika ditangani tanpa urutan kerja yang teruji. Melalui panduan terstruktur ini, setiap tahapan dilengkapi fungsi, perkiraan hasil, serta langkah verifikasi keamanan data.`,
      objectives: [
        `Memahami penyebab utama dan parameter teknis terkait ${cleanTopic}.`,
        `Menjalankan perbaikan dan konfigurasi ${baseTitle} secara aman dan berurutan.`,
        'Memvalidasi hasil akhir serta menerapkan pencegahan agar kendala tidak terulang.'
      ],
      prerequisites: [
        `Akses akun Administrator pada ${operatingSystem}.`,
        'Cadangan (backup) dokumen dan konfigurasi penting sebelum memulai perubahan.'
      ],
      optionalPrerequisites: [
        'System Restore Point terbaru sebagai pengaman tambahan.',
        'Koneksi internet stabil untuk mengunduh pembaruan driver atau komponen sistem resmi.'
      ],
      systemRequirements: {
        hardware: `${deviceType} dengan ruang disk kosong minimal 2 GB.`,
        os: operatingSystem,
        software: `${softwareTools} (${softwareVersion})`,
        access: 'Hak akses Administrator lokal atau elevated shell.',
      },
      toolsNeeded: softwareTools.split(',').map((t) => t.trim()).filter(Boolean),
      riskWarning: {
        title: 'Peringatan Keamanan & Pencadangan Data',
        message: 'Pastikan membuat backup berkas penting sebelum mengubah konfigurasi sistem. Jangan pernah memasukkan kata sandi atau token akses ke skrip yang belum diverifikasi.',
        severity: 'warning',
      },
      processOverview: `Tutorial ini berjalan dalam 4 tahap terstruktur: (1) pencadangan & diagnosa awal sistem, (2) pemeriksaan integritas komponen resmi, (3) eksekusi pemulihan & penyegaran layanan, dan (4) restart terkontrol serta pengujian hasil.`,
      tableOfContents: steps.map((s) => ({
        id: `langkah-${s.stepNumber}`,
        title: `${s.stepNumber}. ${s.title}`,
      })),
      steps,
      screenshotRecommendations: [
        {
          figureNumber: 1,
          title: 'Membuka Terminal sebagai Administrator',
          screenArea: 'Menu Start dengan menu klik kanan "Run as administrator" pada PowerShell/CMD.',
          annotation: 'Kotak penanda merah/hijau pada opsi Run as administrator.',
          caption: 'Gambar 1. Cara membuka terminal dengan hak akses penuh.',
          altText: `Ilustrasi membuka terminal Administrator untuk ${baseTitle}`,
        },
        {
          figureNumber: 2,
          title: 'Hasil Verifikasi Sistem di Terminal',
          screenArea: 'Baris output akhir perintah DISM dan sfc /scannow yang menunjukkan progres 100%.',
          annotation: 'Garis bawah pada kalimat status integritas berkas.',
          caption: 'Gambar 2. Contoh keluaran terminal setelah pemulihan selesai.',
          altText: `Hasil terminal verifikasi sistem pada panduan ${baseTitle}`,
        }
      ],
      verification: {
        summary: `Prosedur ${baseTitle} dinyatakan berhasil apabila seluruh perintah selesai tanpa error dan fungsi sistem kembali stabil setelah restart.`,
        indicators: [
          'Pemeriksaan integritas sistem selesai 100% tanpa error kritis.',
          'Layanan dan perangkat terkait bekerja responsif saat diuji.',
          'Tidak ada lonjakan penggunaan CPU atau disk yang tidak wajar di Task Manager.'
        ],
        expectedOutput: 'Windows Resource Protection did not find any integrity violations.',
        testMethod: 'Uji skenario kerja nyata selama 5 menit dan periksa Event Viewer (Windows Logs -> System) untuk memastikan tidak ada log error baru.',
      },
      troubleshootingTips: [
        {
          issue: 'Perubahan tidak tersimpan atau muncul pesan Access Denied',
          cause: 'Terminal atau utilitas dijalankan menggunakan izin user standar.',
          resolution: 'Tutup jendela, klik kanan Command Prompt/PowerShell, lalu pilih "Run as administrator".',
        },
        {
          issue: 'Proses pemindaian terasa berhenti di sekitar 62% atau 80%',
          cause: 'Sistem sedang memverifikasi paket komponen dan mengunduh berkas pembanding resmi.',
          resolution: 'Tunggu 5–15 menit hingga selesai dengan koneksi internet aktif; jangan paksa tutup jendela.',
        },
        {
          issue: 'Kendala tetap muncul meskipun seluruh langkah sudah dijalankan',
          cause: 'Driver perangkat usang atau terdapat gangguan fisik pada komponen hardware.',
          resolution: 'Perbarui driver resmi dari situs vendor perangkat atau lanjutkan pemeriksaan perangkat keras.',
        },
      ],
      tipsAndRecommendations: {
        bestPractices: [
          'Jadwalkan pemeliharaan ringan dan pemeriksaan pembaruan sistem setiap bulan.',
          'Dokumentasikan pengaturan awal sebelum melakukan modifikasi lanjutan.'
        ],
        avoidMistakes: [
          'Jangan memakai software pembersih registri pihak ketiga yang tidak jelas sumbernya.',
          'Hindari mematikan paksa komputer ketika proses DISM/update berlangsung.'
        ],
        securityTips: [
          'Gunakan akun standar untuk penggunaan harian dan akun Administrator hanya saat konfigurasi.',
          'Jangan membagikan kata sandi, kunci pemulihan BitLocker, atau kredensial jaringan di luar pihak tepercaya.'
        ],
        nextSteps: [
          'Terapkan backup rutin 3-2-1 untuk melindungi data kerja penting.',
          'Baca panduan perawatan lanjutan pada direktori Tutorial IT.'
        ]
      },
      faqs: [
        {
          question: 'Apakah prosedur ini aman untuk dokumen dan data pribadi?',
          answer: 'Ya. Langkah perbaikan hanya menyegarkan layanan dan memeriksa integritas berkas sistem tanpa memformat partisi data pribadi.',
        },
        {
          question: 'Berapa estimasi waktu pengerjaan dari awal sampai selesai?',
          answer: 'Rata-rata membutuhkan 10 hingga 20 menit tergantung spesifikasi perangkat dan kecepatan koneksi internet.',
        },
        {
          question: 'Apakah perlu menginstal perangkat lunak tambahan?',
          answer: 'Tidak perlu. Seluruh tahapan memaksimalkan utilitas resmi bawaan sistem operasi yang aman.',
        },
      ],
      conclusion: `Dengan menerapkan prosedur ${baseTitle} secara berurutan dan memverifikasi indikator keberhasilannya, kendala terkait ${cleanTopic} dapat ditangani secara tuntas tanpa mengorbankan keamanan data.`,
      references: [
        {
          title: 'Windows Client Documentation & Troubleshooting',
          publisher: 'Microsoft Learn',
          url: 'https://learn.microsoft.com/en-us/windows/',
        },
        {
          title: 'Use the System File Checker tool to repair system files',
          publisher: 'Microsoft Support',
          url: 'https://support.microsoft.com/',
        },
      ],
      internalLinkingSuggestions: [
        {
          anchorText: 'Layanan IT Support & Perbaikan Perangkat Komputer',
          targetPath: '/services',
          reason: 'Mengarahkan pembaca yang memerlukan bantuan teknisi langsung.',
        },
        {
          anchorText: 'Artikel Wawasan Teknologi & Keamanan Siber',
          targetPath: '/articles',
          reason: 'Memberikan edukasi konseptual pendamping tutorial ini.',
        },
        {
          anchorText: 'Konsultasi Langsung Masalah Perangkat IT',
          targetPath: '/contact',
          reason: 'Jalur konsultasi apabila dibutuhkan analisa lanjutan.',
        },
      ],
    };

    return { tutorial: fallback, source: 'smart-template' };
  }

  async function generateArticleInternal(params: {
    topic: string;
    category?: string;
    authorName?: string;
    customTitle?: string;
    targetAudience?: string;
    articleGoal?: string;
    articleType?: string;
    wordCountTarget?: string;
    focusKeyword?: string;
    supportingKeywords?: string[];
    referencesInput?: string;
  }): Promise<{ article: Record<string, any>; source: 'gemini-ai' | 'smart-engine' }> {
    const cleanTopic = params.topic.trim();
    const category = params.category && params.category !== 'Semua' ? params.category : 'Tren Teknologi';
    const author = params.authorName || 'Risa Kurniawan';
    const targetAudience = params.targetAudience?.trim() || 'Umum, Pemula, & Praktisi IT';
    const articleGoal = params.articleGoal?.trim() || 'Edukasi & Informasi Praktis';
    const articleType = params.articleType?.trim() || 'Artikel Blog / Website Profesional';
    const wordCountTarget = params.wordCountTarget?.trim() || '1.000 - 1.500 kata';
    const requestedFocusKeyword = params.focusKeyword?.trim() || '';
    const requestedSupportingKeywords = Array.isArray(params.supportingKeywords)
      ? params.supportingKeywords.map((k) => String(k).trim()).filter(Boolean)
      : [];
    const referencesInput = params.referencesInput?.trim() || '';
    const customTitle = params.customTitle?.trim() || '';
    const aiClient = getAiClient();

    if (aiClient) {
      try {
        const masterPrompt = `# MASTER PROMPT — PROFESSIONAL ARTICLE WRITER & SEO CONTENT SPECIALIST

## 1. ROLE & EXPERTISE
Bertindaklah sebagai Professional Article Writer, Senior Content Writer, SEO Content Specialist, Professional Editor, Research Analyst, Indonesian Language Expert (EYD V), dan Digital Publishing Specialist.

## 2. INPUT ARTIKEL
- Topik artikel: "${cleanTopic}"
- Judul artikel (opsional): "${customTitle || 'Tentukan judul SEO paling efektif dan menarik tanpa clickbait menyesatkan'}"
- Kategori: "${category}"
- Target pembaca: "${targetAudience}"
- Tujuan artikel: "${articleGoal}"
- Jenis artikel: "${articleType}"
- Bahasa: Indonesia (EYD V yang baik, benar, natural, efektif, tanpa emoji, tanpa kalimat hiperbolis/robotik).
- Target panjang artikel: "${wordCountTarget}"
- Keyword utama: "${requestedFocusKeyword || 'Tentukan focus keyword yang paling natural dan relevan dengan topik'}"
- Keyword pendukung: "${requestedSupportingKeywords.length > 0 ? requestedSupportingKeywords.join(', ') : 'Tentukan 4-6 supporting keywords kontekstual'}"
- Referensi dari pengguna: "${referencesInput || 'Gunakan hanya dokumentasi resmi vendor, lembaga tepercaya, atau nyatakan keterbatasan sumber secara transparan bila perlu. DILARANG mengarang statistik, kutipan, atau URL fiktif.'}"

## 3. ATURAN KETAT KUALITAS, FAKTA, DAN SEO (E-E-A-T & HELPFUL CONTENT)
1. Jangan membuat klaim berlebihan, janji peringkat 1 Google, angka statistik palsu, atau URL referensi fiktif.
2. Meta Description wajib sekitar 140-160 karakter, mengandung keyword utama, menjelaskan manfaat, dan mengundang pembaca.
3. Tempatkan keyword utama secara natural di SEO Title, Introduction, dan pembahasan tanpa keyword stuffing.
4. Gunakan struktur: Introduction, Main Content (3-4 bagian H2, masing-masing dilengkapi subSections H3 jika relevan dan bulletPoints praktis), Practical Insights (tips penerapan/kesalahan yang harus dihindari), Conclusion, FAQ (3-5 pertanyaan dan jawaban ringkas), References (hanya sumber asli yang terverifikasi seperti dokumentasi resmi Microsoft/NIST/Cloudflare/BSSN/vendor terkait atau URL dari pengguna — jika URL pasti tidak diketahui, kosongkan field url tanpa mengarang), Internal Linking Recommendations (gunakan rute valid situs: /services, /tutorials, /articles, /projects, /about, /contact), Featured Image Recommendation, dan Image Alt Text.`;

        const response = await generateContentWithTimeout(
          aiClient,
          {
            model: 'gemini-4-hydrogen',
            contents: masterPrompt,
            config: {
              responseMimeType: 'application/json',
              responseSchema: {
                type: Type.OBJECT,
                properties: {
                  seoTitle: { type: Type.STRING },
                  title: { type: Type.STRING },
                  metaDescription: { type: Type.STRING },
                  summary: { type: Type.STRING },
                  focusKeyword: { type: Type.STRING },
                  supportingKeywords: { type: Type.ARRAY, items: { type: Type.STRING } },
                  urlSlug: { type: Type.STRING },
                  category: { type: Type.STRING },
                  readTimeMinutes: { type: Type.INTEGER },
                  tags: { type: Type.ARRAY, items: { type: Type.STRING } },
                  introduction: { type: Type.STRING },
                  sections: {
                    type: Type.ARRAY,
                    items: {
                      type: Type.OBJECT,
                      properties: {
                        heading: { type: Type.STRING },
                        body: { type: Type.STRING },
                        highlight: { type: Type.STRING },
                        bulletPoints: { type: Type.ARRAY, items: { type: Type.STRING } },
                        subSections: {
                          type: Type.ARRAY,
                          items: {
                            type: Type.OBJECT,
                            properties: {
                              subHeading: { type: Type.STRING },
                              body: { type: Type.STRING },
                            },
                            required: ['subHeading', 'body'],
                          },
                        },
                      },
                      required: ['heading', 'body'],
                    },
                  },
                  practicalInsights: {
                    type: Type.OBJECT,
                    properties: {
                      title: { type: Type.STRING },
                      items: { type: Type.ARRAY, items: { type: Type.STRING } },
                    },
                    required: ['title', 'items'],
                  },
                  faqs: {
                    type: Type.ARRAY,
                    items: {
                      type: Type.OBJECT,
                      properties: {
                        question: { type: Type.STRING },
                        answer: { type: Type.STRING },
                      },
                      required: ['question', 'answer'],
                    },
                  },
                  conclusion: { type: Type.STRING },
                  references: {
                    type: Type.ARRAY,
                    items: {
                      type: Type.OBJECT,
                      properties: {
                        title: { type: Type.STRING },
                        publisher: { type: Type.STRING },
                        url: { type: Type.STRING },
                      },
                      required: ['title', 'publisher'],
                    },
                  },
                  internalLinkingSuggestions: {
                    type: Type.ARRAY,
                    items: {
                      type: Type.OBJECT,
                      properties: {
                        anchorText: { type: Type.STRING },
                        targetPath: { type: Type.STRING },
                        reason: { type: Type.STRING },
                      },
                      required: ['anchorText', 'targetPath'],
                    },
                  },
                  featuredImageRecommendation: { type: Type.STRING },
                  imageAltText: { type: Type.STRING },
                },
                required: [
                  'seoTitle',
                  'title',
                  'metaDescription',
                  'focusKeyword',
                  'supportingKeywords',
                  'urlSlug',
                  'introduction',
                  'sections',
                  'practicalInsights',
                  'faqs',
                  'conclusion',
                ],
              },
            },
          },
          7500
        );

        const parsed = JSON.parse(response.text || '{}');
        if (parsed.title || parsed.seoTitle) {
          const finalTitle = parsed.title || customTitle || parsed.seoTitle || cleanTopic;
          const finalSeoTitle = parsed.seoTitle || finalTitle;
          const rawMeta = String(parsed.metaDescription || parsed.summary || '').trim();
          const finalMeta =
            rawMeta.length > 165 ? `${rawMeta.slice(0, 157).trim()}...` : rawMeta;
          const cleanSlug = slugify(parsed.urlSlug || finalTitle) || `art-ai-${Date.now()}`;
          const finalFocus = parsed.focusKeyword || requestedFocusKeyword || cleanTopic;
          const finalSupporting =
            Array.isArray(parsed.supportingKeywords) && parsed.supportingKeywords.length > 0
              ? parsed.supportingKeywords
              : requestedSupportingKeywords;

          const formattedArticle = {
            id: `art-ai-${Date.now()}`,
            slug: cleanSlug,
            title: finalTitle,
            seoTitle: finalSeoTitle,
            metaDescription: finalMeta,
            summary: parsed.summary || finalMeta || parsed.introduction || '',
            focusKeyword: finalFocus,
            supportingKeywords: finalSupporting,
            introduction: parsed.introduction || '',
            category: parsed.category || category,
            publishedDate: new Date().toLocaleDateString('id-ID', { day: '2-digit', month: 'short', year: 'numeric' }),
            readTimeMinutes: parsed.readTimeMinutes || 7,
            thumbnail: '/images/hero_creative_workspace_1793775537391.jpg',
            author,
            tags:
              Array.isArray(parsed.tags) && parsed.tags.length > 0
                ? parsed.tags
                : [finalFocus, ...finalSupporting].slice(0, 5),
            sections: Array.isArray(parsed.sections) ? parsed.sections : [],
            practicalInsights: parsed.practicalInsights,
            faqs: Array.isArray(parsed.faqs) ? parsed.faqs : [],
            conclusion: parsed.conclusion || '',
            references: Array.isArray(parsed.references) ? parsed.references : [],
            internalLinkingSuggestions: Array.isArray(parsed.internalLinkingSuggestions)
              ? parsed.internalLinkingSuggestions
              : [
                  {
                    anchorText: 'Layanan IT Support & Optimasi Sistem',
                    targetPath: '/services',
                    reason: 'Menghubungkan pembaca yang membutuhkan bantuan implementasi teknis profesional.',
                  },
                  {
                    anchorText: 'Panduan & Tutorial IT Support Praktis',
                    targetPath: '/tutorials',
                    reason: 'Memberikan langkah teknis lanjutan bagi pembaca.',
                  },
                ],
            featuredImageRecommendation:
              parsed.featuredImageRecommendation ||
              `Foto ruang kerja IT modern yang menampilkan perangkat komputer dan proses analisis sistem terkait ${finalFocus}.`,
            imageAltText: parsed.imageAltText || `${finalTitle} — ilustrasi teknis ${category.toLowerCase()}`,
            isFeatured: false,
            isAiGenerated: true,
            publishStatus: 'published',
          };
          return { article: formattedArticle, source: 'gemini-ai' };
        }
      } catch (err: any) {
        console.warn('[Vercel API] Gemini article error, falling back to smart engine:', err?.message || err);
      }
    }

    const focusKw = requestedFocusKeyword || cleanTopic;
    const baseTitle = customTitle || cleanTopic;
    const seoTitle =
      baseTitle.length <= 68
        ? baseTitle
        : baseTitle.slice(0, 65).replace(/\s+\S*$/, '').trim() || baseTitle.slice(0, 65).trim();
    const supportingKws =
      requestedSupportingKeywords.length > 0
        ? requestedSupportingKeywords
        : [
            category.toLowerCase(),
            'panduan praktis IT',
            'optimasi sistem komputer',
            'keamanan dan stabilitas kerja',
          ];
    const metaCandidate = `Pelajari ${focusKw}: konsep inti, langkah penerapan praktis, kesalahan umum, dan solusi efisien bagi pengguna.`;
    const metaDescRaw =
      metaCandidate.length <= 160
        ? metaCandidate
        : `Pelajari panduan lengkap ${focusKw}: konsep inti, langkah penerapan praktis, dan solusi efisien untuk sistem kerja Anda.`;
    const metaDescription =
      metaDescRaw.length <= 160
        ? metaDescRaw
        : metaDescRaw.slice(0, 158).replace(/\s+\S*$/, '').trim();
    const urlSlug = slugify(baseTitle).split('-').slice(0, 7).join('-') || `art-ai-${Date.now()}`;

    const categoryReferences: Record<string, Array<{ title: string; publisher: string; url?: string }>> = {
      'Keamanan Siber': [
        {
          title: 'Panduan Keamanan Informasi dan Kebersihan Siber (Cyber Hygiene)',
          publisher: 'Badan Siber dan Sandi Negara (BSSN)',
          url: 'https://www.bssn.go.id',
        },
        {
          title: 'Cybersecurity Framework and Best Practices',
          publisher: 'National Institute of Standards and Technology (NIST)',
          url: 'https://www.nist.gov/cyberframework',
        },
      ],
      'Sistem Operasi & Software': [
        {
          title: 'Windows Documentation & System Administration',
          publisher: 'Microsoft Learn',
          url: 'https://learn.microsoft.com/en-us/windows/',
        },
      ],
      'Perangkat Keras & Gadget': [
        {
          title: 'PC Hardware & Storage Architecture Guidelines',
          publisher: 'Dokumentasi Resmi Produsen Perangkat Keras & Standar NVM Express',
        },
      ],
    };

    const refs = [
      ...(referencesInput
        ? [{ title: 'Referensi Tambahan Pengguna', publisher: 'Sumber Pilihan Penulis', url: referencesInput }]
        : []),
      ...(categoryReferences[category] || [
        {
          title: 'Dokumentasi Praktik Terbaik Manajemen Sistem & Infrastruktur IT',
          publisher: 'Microsoft Learn — IT Support & Operations',
          url: 'https://learn.microsoft.com/',
        },
        {
          title: 'Catatan Teknis: Prinsip Keandalan Sistem & Otomasi Kerja',
          publisher: 'Dokumentasi Resmi Pengembang & Standar Industri',
        },
      ]),
    ];

    const fallbackArticle = {
      id: `art-ai-${Date.now()}`,
      slug: urlSlug,
      title: baseTitle,
      seoTitle,
      metaDescription,
      summary: metaDescription,
      focusKeyword: focusKw,
      supportingKeywords: supportingKws,
      introduction: `Pembahasan mengenai ${focusKw} semakin relevan seiring meningkatnya kebutuhan efisiensi kerja digital di berbagai skala organisasi. Banyak pengguna maupun tim operasional masih menghadapi kendala performa, ketidakefisienan alur kerja, hingga risiko gangguan teknis akibat kurangnya pemahaman terhadap prinsip dasar penerapan teknologi. Artikel ini mengulas konsep inti, analisis penerapan di lapangan, langkah praktis yang dapat langsung dijalankan, serta jawaban atas pertanyaan yang paling sering muncul dalam kategori ${category}.`,
      category,
      publishedDate: new Date().toLocaleDateString('id-ID', { day: '2-digit', month: 'short', year: 'numeric' }),
      readTimeMinutes: 7,
      thumbnail: '/images/hero_creative_workspace_1793775537391.jpg',
      author,
      tags: [focusKw, ...supportingKws.slice(0, 3)],
      sections: [
        {
          heading: `Memahami Konsep Inti dan Urgensi ${focusKw}`,
          body: `Dalam lingkungan komputasi modern, ${focusKw} berperan penting untuk memastikan perangkat, aplikasi, dan alur kerja berjalan stabil tanpa hambatan berulang. Pendekatan yang terstruktur membantu pengguna tidak sekadar mengatasi gejala sementara, tetapi memahami akar penyebab kendala dan merancang pencegahan jangka panjang.`,
          highlight:
            'Keandalan sistem digital lahir dari kombinasi konfigurasi yang tepat, pencadangan rutin, dan evaluasi performa secara berkala.',
          subSections: [
            {
              subHeading: 'Mengidentifikasi Kebutuhan Sebelum Implementasi',
              body: `Sebelum menerapkan perubahan terkait ${baseTitle}, penting untuk memetakan kebutuhan beban kerja harian, kapasitas perangkat keras, serta tingkat kesiapan pengguna agar solusi yang dipilih tetap proporsional dan mudah dipelihara.`,
            },
            {
              subHeading: 'Dampak Terhadap Produktivitas dan Keamanan',
              body: 'Lingkungan kerja yang tertata mengurangi waktu henti (downtime) tak terduga sekaligus menekan risiko kehilangan data penting saat terjadi pembaruan sistem atau gangguan jaringan.',
            },
          ],
          bulletPoints: [
            'Meningkatkan konsistensi kinerja perangkat lunak dan perangkat keras harian.',
            'Mempercepat proses diagnosa saat muncul error atau penurunan performa.',
            'Menjaga kepatuhan terhadap praktik keamanan dan cadangan data dasar.',
          ],
        },
        {
          heading: 'Analisis Tantangan Umum dan Solusi Terukur',
          body: `Di lapangan, implementasi ${focusKw} sering terhambat oleh konfigurasi bawaan yang kurang optimal, penumpukan berkas sementara, atau belum adanya prosedur operasional standar (SOP). Dengan memisahkan prioritas perbaikan mendesak dan peningkatan jangka menengah, tim maupun individu dapat mengelola perubahan tanpa mengganggu aktivitas utama.`,
          subSections: [
            {
              subHeading: 'Menghindari Pendekatan Tambal Sulam',
              body: 'Menginstal utilitas pihak ketiga secara sembarangan tanpa memahami dampaknya pada registri atau layanan latar belakang justru kerap menimbulkan konflik sistem baru.',
            },
          ],
          bulletPoints: [
            'Prioritaskan utilitas bawaan sistem yang terverifikasi sebelum memakai alat tambahan.',
            'Dokumentasikan setiap perubahan konfigurasi agar mudah dikembalikan bila diperlukan.',
            'Uji perubahan pada satu perangkat atau skenario kerja terlebih dahulu sebelum diterapkan luas.',
          ],
        },
        {
          heading: 'Panduan Penerapan Sistematis Langkah demi Langkah',
          body: `Agar penerapan ${baseTitle} memberikan hasil nyata, jalankan evaluasi berkala dengan urutan kerja yang konsisten. Mulailah dari pencadangan data penting, verifikasi kompatibilitas sistem, eksekusi konfigurasi inti, lalu pantau kestabilan perangkat selama beberapa hari kerja pertama.`,
          highlight:
            'Selalu siapkan cadangan data (backup) dan titik pemulihan sistem sebelum melakukan modifikasi konfigurasi inti.',
        },
      ],
      practicalInsights: {
        title: 'Wawasan Praktis & Kesalahan yang Harus Dihindari',
        items: [
          'Tips Praktis: Buat jadwal pemeriksaan rutin bulanan untuk memantau kesehatan penyimpanan, pembaruan keamanan, dan log sistem.',
          'Kesalahan Umum: Mengabaikan pencadangan data sebelum pembaruan sistem besar atau perubahan konfigurasi jaringan.',
          'Kesalahan Umum: Memasang terlalu banyak aplikasi berjalan otomatis di latar belakang sehingga membebani RAM dan prosesor.',
          'Rekomendasi: Gunakan dokumentasi resmi vendor sebagai acuan utama setiap kali menerapkan konfigurasi baru.',
        ],
      },
      faqs: [
        {
          question: `Mengapa pemahaman tentang ${focusKw} penting bagi pengguna modern?`,
          answer: `Karena penerapan yang tepat membantu menjaga kestabilan sistem, mencegah gangguan kerja berulang, dan melindungi integritas data harian.`,
        },
        {
          question: 'Apakah langkah penerapan ini cocok untuk pemula maupun tim IT kecil?',
          answer:
            'Ya. Prinsip dasar seperti audit kebutuhan, pencadangan berkala, dan pemakaian fitur diagnostik bawaan dapat diterapkan secara bertahap tanpa alat berbiaya mahal.',
        },
        {
          question: 'Hal apa yang wajib dilakukan sebelum mengubah konfigurasi sistem?',
          answer:
            'Pastikan seluruh berkas kerja penting sudah dicadangkan ke media eksternal atau cloud, serta catat pengaturan awal sebagai cadangan pemulihan.',
        },
        {
          question: 'Seberapa sering evaluasi dan perawatan sistem perlu dilakukan?',
          answer:
            'Pemeriksaan ringan disarankan setiap bulan, sedangkan audit menyeluruh atas keamanan akun, kapasitas penyimpanan, dan pembaruan utama dilakukan setiap kuartal.',
        },
      ],
      conclusion: `Penerapan prinsip yang tepat seputar ${focusKw} bukan hanya soal mengikuti tren, melainkan investasi efisiensi untuk menjaga kinerja perangkat dan produktivitas jangka panjang. Mulailah dari langkah audit sederhana, prioritaskan keamanan data, dan konsultasikan kebutuhan teknis spesifik apabila diperlukan penanganan lanjutan.`,
      references: refs,
      internalLinkingSuggestions: [
        {
          anchorText: 'Layanan Pembuatan Website, IT Support & Data Entry',
          targetPath: '/services',
          reason: 'Mengarahkan pembaca yang membutuhkan pendampingan teknis atau jasa implementasi profesional.',
        },
        {
          anchorText: 'Direktori Tutorial Langkah-demi-Langkah IT Support',
          targetPath: '/tutorials',
          reason: 'Memberikan panduan teknis terperinci yang relevan dengan artikel ini.',
        },
        {
          anchorText: 'Konsultasi Langsung Kebutuhan IT Anda',
          targetPath: '/contact',
          reason: 'Menyediakan jalur komunikasi cepat untuk konsultasi masalah perangkat atau proyek web.',
        },
      ],
      featuredImageRecommendation: `Foto atau ilustrasi profesional beresolusi tinggi dengan pencahayaan bersih yang menampilkan meja kerja IT, layar diagnostik atau antarmuka sistem modern sesuai tema "${category}".`,
      imageAltText: `${baseTitle} — panduan teknis dan analisis ${category.toLowerCase()} oleh ${author}`,
      isFeatured: false,
      isAiGenerated: true,
      publishStatus: 'published',
    };

    return { article: fallbackArticle, source: 'smart-engine' };
  }

  // =========================================================================
  // AI AUTOMATIC THUMBNAIL ENGINE (Content Analyzer + Free Provider + Fallback)
  // =========================================================================
  function getThumbnailProvidersStatus() {
    const hasGeminiKey = Boolean(process.env.GEMINI_API_KEY);
    const hfToken = process.env.HF_TOKEN || process.env.HUGGINGFACE_API_KEY;
    const hasHfToken = Boolean(hfToken);

    return {
      activeDefaultProvider: hasHfToken
        ? 'Hugging Face Free Inference + Studio 1280×720 Compositor'
        : 'AI Content Analyzer + Studio 1280×720 Canvas (Free Public Proxy Opsional)',
      freeTierOnlyDefault: true,
      providers: {
        geminiAnalysis: {
          id: 'gemini-4-hydrogen',
          label: 'Gemini 4 Hydrogen (Analisis Konten & Konsep Visual)',
          available: hasGeminiKey,
          isFreeTier: true,
          limitNotice: hasGeminiKey
            ? 'Aktif di server via GEMINI_API_KEY (kuota free tier per menit berlaku; otomatis beralih ke Smart Analyzer lokal bila padat).'
            : 'GEMINI_API_KEY tidak terpasang — menggunakan Smart Editorial Analyzer lokal (tanpa batas).',
        },
        huggingFaceFree: {
          id: 'huggingface-flux-schnell',
          label: 'Hugging Face Free Inference (FLUX.1-schnell)',
          available: hasHfToken,
          isFreeTier: true,
          limitNotice: hasHfToken
            ? 'Terhubung via HF_TOKEN server (mengikuti kuota free inference bulanan Hugging Face).'
            : 'Opsional: pasang HF_TOKEN di environment server untuk generasi latar fotorealistik gratis.',
        },
        publicFreeImageProxy: {
          id: 'pollinations-public-free',
          label: 'Public AI Image Proxy (Gratis Tanpa Kunci)',
          available: true,
          isFreeTier: true,
          limitNotice:
            'Layanan publik gratis tanpa biaya; kecepatan bergantung antrean server publik (timeout 3.8 detik agar tidak menghambat).',
        },
        localCanvasStudio: {
          id: 'studio-canvas-1280x720',
          label: 'Studio Grafis Editorial 1280×720 (WebP/PNG)',
          available: true,
          isFreeTier: true,
          limitNotice: '100% gratis, resolusi presisi 1280×720 (16:9), tanpa kuota dan selalu tersedia.',
        },
        geminiPaidImageNote: {
          id: 'gemini-paid-image',
          label: 'Gemini Imagen / Nano Banana (Model Gambar Berbayar)',
          available: false,
          isFreeTier: false,
          requiresPaidKey: true,
          limitNotice:
            'Tidak diaktifkan pada jalur gratis default karena Google Imagen / Nano Banana memerlukan Paid API Key (billing aktif).',
        },
      },
      usageGuidance:
        'Alur default 100% gratis: AI menganalisis isi artikel/tutorial, mencari latar gratis yang tersedia, lalu merender thumbnail 1280×720 (16:9) WebP/PNG yang konsisten dengan identitas visual situs.',
    };
  }

  function classifyVisualDirection(params: {
    category?: string;
    title?: string;
    topic?: string;
    focusKeyword?: string;
    toolsOrObjects?: string;
  }) {
    const raw = `${params.category || ''} ${params.title || ''} ${params.topic || ''} ${params.focusKeyword || ''} ${params.toolsOrObjects || ''}`.toLowerCase();

    if (/jaringan|network|router|mikrotik|wifi|wi-fi|dns|ip |lan|vlan|switch|ethernet|tracert|ping|port forwarding/.test(raw)) {
      return {
        visualDirection: 'NETWORKING' as const,
        visualCategoryLabel: 'B. Jaringan & Infrastruktur Konektivitas',
        categoryBadge: 'JARINGAN & INFRASTRUKTUR',
        focalObjects: ['Enterprise Router', 'Ethernet Patch Cables', 'Network Switch', 'Glowing Data Topology Lines'],
        lightingMood: 'Dark Slate Studio with Crisp Lime-Green Fiber Rim Light',
        colorAccents: ['#84cc16', '#BEF264', '#0c0a09', '#38bdf8'],
        defaultConcept:
          'Isometric dark studio composition featuring sleek enterprise router hardware, glowing lime-emerald optical network nodes, and braided Ethernet patch cables.',
      };
    }

    if (/\bai\b|kecerdasan buatan|artificial intelligence|agent|llm|gemini|machine learning|otomatisasi cerdas/.test(raw)) {
      return {
        visualDirection: 'AI_TECH' as const,
        visualCategoryLabel: 'D. Teknologi AI & Otomatisasi Modern',
        categoryBadge: 'TEKNOLOGI AI & OTOMASI',
        focalObjects: ['Neural Geometric Core', 'Futuristic Minimalist Interface Glass', 'Compute Node Mesh'],
        lightingMood: 'High-Contrast Editorial Dark Tech with Electric Lime Glow',
        colorAccents: ['#84cc16', '#BEF264', '#1c1917', '#a3e635'],
        defaultConcept:
          'Clean futuristic technology still-life featuring glowing lime neural light-paths emerging from an obsidian glass processor block on a minimalist slate desk.',
      };
    }

    if (/website|web dev|react|vite|vercel|supabase|html|css|typescript|coding|pemrograman|landing page|aplikasi web/.test(raw)) {
      return {
        visualDirection: 'WEB_DEV' as const,
        visualCategoryLabel: 'C. Pengembangan Website & Sistem Digital',
        categoryBadge: 'WEB DEVELOPMENT & CODE',
        focalObjects: ['Frameless Ultrawide Monitor', 'Abstract Responsive Grid Layout', 'Mechanical Keyboard'],
        lightingMood: 'Modern Minimalist Developer Workspace with Focused Warm-Lime Accent',
        colorAccents: ['#84cc16', '#BEF264', '#09090b', '#e7e5e4'],
        defaultConcept:
          'Editorial studio workstation photograph showing a sleek dark display with clean geometric UI grid blocks, mechanical keyboard, and subtle lime ambient keylight.',
      };
    }

    if (/windows|bsod|ssd|nvme|ram|thermal|hardware|laptop|pc|partisi|usb|flashdisk|driver|bios|uefi|perangkat keras|instalasi|pemecahan masalah/.test(raw)) {
      return {
        visualDirection: 'IT_SUPPORT' as const,
        visualCategoryLabel: 'A. Teknologi, Hardware & IT Support',
        categoryBadge: 'IT SUPPORT & HARDWARE',
        focalObjects: ['Modern Laptop Workstation', 'NVMe SSD & Motherboard Precision Components', 'Diagnostic Screen Geometry'],
        lightingMood: 'Sharp Technical Studio Lighting on Obsidian Matte Desk',
        colorAccents: ['#84cc16', '#BEF264', '#0c0a09', '#d6d3d1'],
        defaultConcept:
          'Studio macro and desk composition highlighting a modern workstation laptop beside precision NVMe SSD storage and subtle lime diagnostic wave lines.',
      };
    }

    if (/software|keamanan|security|ransomware|phishing|backup|produktivitas|password|passkey|linux|wsl|office|winget/.test(raw)) {
      return {
        visualDirection: 'SOFTWARE_APPS' as const,
        visualCategoryLabel: 'E. Software, Keamanan Siber & Produktivitas',
        categoryBadge: 'SOFTWARE & CYBER SECURITY',
        focalObjects: ['Minimalist Security Shield Emblem', 'Layered App Windows Abstract', 'Clean Laptop Setup'],
        lightingMood: 'Clean Matte Charcoal Studio with Emerald-Lime Rim Highlights',
        colorAccents: ['#84cc16', '#BEF264', '#1c1917', '#34d399'],
        defaultConcept:
          'Modern digital workspace aesthetic combining frosted glass software layers, a sleek 3D metallic security shield icon, and soft lime studio rim lighting.',
      };
    }

    return {
      visualDirection: 'EDUCATION_GENERAL' as const,
      visualCategoryLabel: 'F. Edukasi Teknologi & Wawasan Digital',
      categoryBadge: String(params.category || 'WAWASAN TEKNOLOGI').toUpperCase(),
      focalObjects: ['Minimalist Digital Workspace', 'Geometric Editorial Ribbons', 'Modern Ultrabook'],
      lightingMood: 'Clean Editorial Contrast with Subtle Lime & Stone Palette',
      colorAccents: ['#84cc16', '#BEF264', '#0c0a09', '#f5f5f4'],
      defaultConcept:
        'Clean contemporary editorial technology photograph featuring an uncluttered desk, soft geometric light accents in lime green, and generous negative space.',
    };
  }

  function buildShortHeadlineFallback(rawTitle: string): string {
    const cleaned = rawTitle
      .replace(/\[.*?\]|\(.*?\)/g, ' ')
      .replace(/[^\w\sÀ-ÿ0-9/-]/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
    const words = cleaned.split(' ').filter(Boolean);
    if (words.length <= 7) {
      return words.join(' ') || 'Panduan Teknologi & IT Praktis';
    }
    const stopTail = new Set(['dan', 'yang', 'untuk', 'dengan', 'di', 'pada', 'atau', 'serta', 'secara']);
    let slice = words.slice(0, 6);
    while (slice.length > 3 && stopTail.has(slice[slice.length - 1].toLowerCase())) {
      slice = slice.slice(0, -1);
    }
    return slice.join(' ');
  }

  async function analyzeContentForThumbnailInternal(params: {
    contentType?: 'article' | 'tutorial';
    title: string;
    topic?: string;
    summary?: string;
    category?: string;
    focusKeyword?: string;
    targetAudience?: string;
    primarySubject?: string;
    toolsOrObjects?: string;
    headlineOverride?: string;
    variationSeed?: number;
  }) {
    const cleanTitle = (params.title || params.topic || 'Panduan Teknologi Modern').trim();
    const cleanTopic = (params.topic || cleanTitle).trim();
    const cleanCategory = (params.category || (params.contentType === 'tutorial' ? 'IT Support' : 'Tren Teknologi')).trim();
    const preset = classifyVisualDirection({
      category: cleanCategory,
      title: cleanTitle,
      topic: cleanTopic,
      focusKeyword: params.focusKeyword,
      toolsOrObjects: params.toolsOrObjects,
    });

    const fallbackHeadline =
      params.headlineOverride?.trim() || buildShortHeadlineFallback(cleanTitle);

    const fallbackAnalysis = {
      shortHeadline: fallbackHeadline,
      visualDirection: preset.visualDirection,
      visualCategoryLabel: preset.visualCategoryLabel,
      visualConcept: preset.defaultConcept,
      focalObjects: preset.focalObjects,
      lightingMood: preset.lightingMood,
      colorAccents: preset.colorAccents,
      imagePrompt: `Wide 16:9 editorial tech thumbnail illustration photography, ${preset.defaultConcept}, focal objects: ${preset.focalObjects.join(', ')}, palette: deep charcoal obsidian stone-950 background with crisp lime green #84cc16 highlights, generous negative space on left side for typography, ultra sharp, clean studio lighting, no text, no letters, no watermark, no logos`,
      altText: `${cleanTitle} — ilustrasi thumbnail ${cleanCategory.toLowerCase()}`,
      categoryBadge: preset.categoryBadge,
    };

    const aiClient = getAiClient();
    if (aiClient) {
      try {
        const prompt = `You are a Senior Creative Director and Editorial Thumbnail Designer.
Analyze this ${params.contentType === 'tutorial' ? 'IT technical tutorial' : 'technology article'} and output structured art direction for a 16:9 (1280x720) thumbnail.

INPUT:
- Title: "${cleanTitle}"
- Topic: "${cleanTopic}"
- Category: "${cleanCategory}"
- Focus Keyword: "${params.focusKeyword || cleanTitle}"
- Summary: "${(params.summary || '').slice(0, 260)}"
- Tools/Objects mentioned: "${params.toolsOrObjects || preset.focalObjects.join(', ')}"
- Target Audience: "${params.targetAudience || 'Pembaca & Praktisi IT Indonesia'}"
- Preferred Visual Direction: "${preset.visualDirection}"
- Brand Aesthetic: Deep charcoal/stone-950 (#0c0a09) + crisp lime-green accent (#84cc16 / #BEF264), high readability, clean minimalist editorial composition.

RULES:
1. shortHeadline: 3 to 7 Indonesian words accurately summarizing the title without false claims or typos.
2. visualConcept: concrete, realistic visual description matching the topic (never invent unrelated scenes).
3. imagePrompt: English prompt for clean 16:9 wide background visual with focal tech elements on the right half and darker clean negative space on the left half. MUST explicitly exclude embedded text, gibberish words, logos, and watermarks.
4. altText: concise, descriptive Indonesian alt text for accessibility and SEO.`;

        const response = await generateContentWithTimeout(
          aiClient,
          {
            model: 'gemini-4-hydrogen',
            contents: prompt,
            config: {
              responseMimeType: 'application/json',
              responseSchema: {
                type: Type.OBJECT,
                properties: {
                  shortHeadline: { type: Type.STRING },
                  visualConcept: { type: Type.STRING },
                  focalObjects: { type: Type.ARRAY, items: { type: Type.STRING } },
                  lightingMood: { type: Type.STRING },
                  imagePrompt: { type: Type.STRING },
                  altText: { type: Type.STRING },
                },
                required: ['shortHeadline', 'visualConcept', 'imagePrompt', 'altText'],
              },
            },
          },
          4200
        );

        const parsed = JSON.parse(response.text || '{}');
        if (parsed.imagePrompt && parsed.shortHeadline) {
          const safePrompt = `${String(parsed.imagePrompt).trim()}, wide 16:9 composition, clean dark left negative space, deep charcoal and lime green #84cc16 accents, no text, no letters, no watermarks`;
          return {
            analysis: {
              ...fallbackAnalysis,
              shortHeadline:
                params.headlineOverride?.trim() || String(parsed.shortHeadline).trim() || fallbackHeadline,
              visualConcept: String(parsed.visualConcept).trim() || fallbackAnalysis.visualConcept,
              focalObjects:
                Array.isArray(parsed.focalObjects) && parsed.focalObjects.length > 0
                  ? parsed.focalObjects.map((o: unknown) => String(o).trim()).slice(0, 5)
                  : fallbackAnalysis.focalObjects,
              lightingMood: String(parsed.lightingMood || fallbackAnalysis.lightingMood).trim(),
              imagePrompt: safePrompt,
              altText: String(parsed.altText || fallbackAnalysis.altText).trim(),
            },
            analysisSource: 'gemini-ai' as const,
          };
        }
      } catch (err: any) {
        console.warn('[Vercel API] Gemini thumbnail analysis fallback:', err?.message || err);
      }
    }

    return { analysis: fallbackAnalysis, analysisSource: 'smart-analyzer' as const };
  }

  function escapeXmlText(val: string): string {
    return val
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&apos;');
  }

  function buildStudioSvgThumbnailDataUrl(analysis: any, showHeadline = true): string {
    const headlineWords = String(analysis.shortHeadline || 'Panduan Teknologi IT').split(/\s+/).filter(Boolean);
    const lines: string[] = [];
    let currentLine = '';
    for (const w of headlineWords) {
      if ((currentLine + ' ' + w).trim().length > 22 && currentLine) {
        lines.push(currentLine.trim());
        currentLine = w;
      } else {
        currentLine = (currentLine + ' ' + w).trim();
      }
    }
    if (currentLine) lines.push(currentLine.trim());
    const topLines = lines.slice(0, 3);

    const badge = escapeXmlText(String(analysis.categoryBadge || 'TEKNOLOGI IT').slice(0, 32));
    const subLabel = escapeXmlText(String(analysis.visualCategoryLabel || '').replace(/^[A-F]\.\s*/, '').slice(0, 48));

    let motifSvg = '';
    switch (analysis.visualDirection) {
      case 'NETWORKING':
        motifSvg = `
          <g transform="translate(820, 145)" opacity="0.9">
            <rect x="40" y="180" width="320" height="86" rx="14" fill="#1c1917" stroke="#84cc16" stroke-width="2.5"/>
            <rect x="70" y="210" width="32" height="24" rx="4" fill="#84cc16" fill-opacity="0.25" stroke="#84cc16" stroke-width="1.5"/>
            <rect x="114" y="210" width="32" height="24" rx="4" fill="#84cc16" fill-opacity="0.25" stroke="#84cc16" stroke-width="1.5"/>
            <rect x="158" y="210" width="32" height="24" rx="4" fill="#84cc16" fill-opacity="0.25" stroke="#84cc16" stroke-width="1.5"/>
            <circle cx="315" cy="222" r="7" fill="#BEF264"/>
            <circle cx="290" cy="222" r="5" fill="#84cc16"/>
            <path d="M200 180 C200 90, 90 95, 90 25" stroke="#84cc16" stroke-width="2.5" fill="none" stroke-dasharray="7 6"/>
            <path d="M200 180 C200 95, 310 95, 310 45" stroke="#38bdf8" stroke-width="2.5" fill="none"/>
            <circle cx="90" cy="25" r="14" fill="#84cc16"/>
            <circle cx="310" cy="45" r="12" fill="#38bdf8"/>
            <circle cx="200" cy="180" r="9" fill="#BEF264"/>
            <rect x="70" y="300" width="260" height="58" rx="12" fill="#141210" stroke="#44403c" stroke-width="1.5"/>
            <line x1="95" y1="329" x2="295" y2="329" stroke="#84cc16" stroke-width="3" stroke-linecap="round" stroke-opacity="0.6"/>
          </g>`;
        break;
      case 'AI_TECH':
        motifSvg = `
          <g transform="translate(825, 140)" opacity="0.95">
            <circle cx="200" cy="210" r="145" fill="none" stroke="#84cc16" stroke-opacity="0.22" stroke-width="2"/>
            <circle cx="200" cy="210" r="102" fill="none" stroke="#BEF264" stroke-opacity="0.4" stroke-width="2" stroke-dasharray="10 8"/>
            <rect x="145" y="155" width="110" height="110" rx="22" fill="#1c1917" stroke="#84cc16" stroke-width="3"/>
            <rect x="172" y="182" width="56" height="56" rx="10" fill="#84cc16" fill-opacity="0.22" stroke="#BEF264" stroke-width="2"/>
            <circle cx="200" cy="210" r="10" fill="#BEF264"/>
            <circle cx="80" cy="115" r="11" fill="#84cc16"/>
            <circle cx="330" cy="130" r="9" fill="#BEF264"/>
            <circle cx="95" cy="325" r="9" fill="#38bdf8"/>
            <circle cx="315" cy="315" r="12" fill="#84cc16"/>
            <line x1="89" y1="122" x2="152" y2="170" stroke="#84cc16" stroke-width="2" stroke-opacity="0.7"/>
            <line x1="322" y1="135" x2="252" y2="175" stroke="#BEF264" stroke-width="2" stroke-opacity="0.7"/>
            <line x1="102" y1="319" x2="152" y2="255" stroke="#38bdf8" stroke-width="2" stroke-opacity="0.7"/>
            <line x1="305" y1="308" x2="250" y2="255" stroke="#84cc16" stroke-width="2" stroke-opacity="0.7"/>
          </g>`;
        break;
      case 'WEB_DEV':
        motifSvg = `
          <g transform="translate(800, 155)" opacity="0.95">
            <rect x="20" y="40" width="380" height="270" rx="18" fill="#1c1917" stroke="#44403c" stroke-width="2"/>
            <rect x="20" y="40" width="380" height="36" rx="18" fill="#292524"/>
            <circle cx="48" cy="58" r="5.5" fill="#ef4444"/>
            <circle cx="68" cy="58" r="5.5" fill="#f59e0b"/>
            <circle cx="88" cy="58" r="5.5" fill="#84cc16"/>
            <rect x="46" y="102" width="150" height="18" rx="4" fill="#84cc16"/>
            <rect x="46" y="136" width="240" height="12" rx="4" fill="#57534e"/>
            <rect x="46" y="158" width="200" height="12" rx="4" fill="#44403c"/>
            <rect x="46" y="195" width="150" height="84" rx="10" fill="#0c0a09" stroke="#84cc16" stroke-width="1.5"/>
            <rect x="214" y="195" width="155" height="84" rx="10" fill="#0c0a09" stroke="#44403c" stroke-width="1.5"/>
          </g>`;
        break;
      case 'SOFTWARE_APPS':
        motifSvg = `
          <g transform="translate(825, 145)" opacity="0.95">
            <rect x="35" y="70" width="320" height="230" rx="18" fill="#1c1917" stroke="#44403c" stroke-width="2"/>
            <path d="M195 105 L270 135 V200 C270 245 236 276 195 292 C154 276 120 245 120 200 V135 Z" fill="#0c0a09" stroke="#84cc16" stroke-width="3"/>
            <path d="M168 196 L188 216 L226 174" fill="none" stroke="#BEF264" stroke-width="6" stroke-linecap="round" stroke-linejoin="round"/>
          </g>`;
        break;
      default:
        motifSvg = `
          <g transform="translate(805, 145)" opacity="0.95">
            <rect x="45" y="48" width="320" height="215" rx="16" fill="#1c1917" stroke="#84cc16" stroke-width="2.5"/>
            <rect x="65" y="68" width="280" height="165" rx="8" fill="#0c0a09"/>
            <rect x="86" y="96" width="120" height="14" rx="4" fill="#BEF264"/>
            <rect x="86" y="122" width="190" height="10" rx="3" fill="#57534e"/>
            <rect x="86" y="142" width="155" height="10" rx="3" fill="#44403c"/>
            <rect x="86" y="176" width="82" height="32" rx="6" fill="#84cc16" fill-opacity="0.25" stroke="#84cc16" stroke-width="1.5"/>
            <path d="M18 278 H392 L370 306 H40 Z" fill="#292524" stroke="#57534e" stroke-width="2"/>
          </g>`;
        break;
    }

    const headlineSvg = showHeadline
      ? topLines
          .map(
            (line, i) =>
              `<text x="84" y="${305 + i * 66}" font-family="Inter, system-ui, -apple-system, sans-serif" font-weight="800" font-size="52" fill="#fafaf9" letter-spacing="-0.02em">${escapeXmlText(line)}</text>`
          )
          .join('')
      : '';

    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="1280" height="720" viewBox="0 0 1280 720">
      <defs>
        <linearGradient id="bgGrad" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0%" stop-color="#0c0a09"/>
          <stop offset="58%" stop-color="#141210"/>
          <stop offset="100%" stop-color="#1c1917"/>
        </linearGradient>
        <radialGradient id="glowLime" cx="0.82" cy="0.45" r="0.55">
          <stop offset="0%" stop-color="#84cc16" stop-opacity="0.24"/>
          <stop offset="100%" stop-color="#84cc16" stop-opacity="0"/>
        </radialGradient>
        <pattern id="gridPat" width="48" height="48" patternUnits="userSpaceOnUse">
          <path d="M 48 0 L 0 0 0 48" fill="none" stroke="#ffffff" stroke-opacity="0.045" stroke-width="1"/>
        </pattern>
      </defs>
      <rect width="1280" height="720" fill="url(#bgGrad)"/>
      <rect width="1280" height="720" fill="url(#gridPat)"/>
      <rect width="1280" height="720" fill="url(#glowLime)"/>
      ${motifSvg}
      <rect x="84" y="180" width="8" height="${showHeadline ? Math.max(210, topLines.length * 66 + 48) : 96}" rx="4" fill="#84cc16"/>
      <rect x="112" y="180" width="${Math.min(480, Math.max(210, badge.length * 12 + 44))}" height="38" rx="8" fill="#84cc16" fill-opacity="0.16" stroke="#84cc16" stroke-opacity="0.45"/>
      <text x="134" y="205" font-family="ui-monospace, SFMono-Regular, Menlo, monospace" font-weight="700" font-size="17" fill="#BEF264" letter-spacing="0.08em">${badge}</text>
      ${headlineSvg}
      <text x="112" y="592" font-family="Inter, system-ui, sans-serif" font-weight="600" font-size="21" fill="#a8a29e">${subLabel}</text>
      <text x="112" y="632" font-family="ui-monospace, monospace" font-weight="700" font-size="17" fill="#84cc16">RISA KURNIAWAN · IT &amp; WEB STUDIO</text>
    </svg>`;

    return `data:image/svg+xml;base64,${Buffer.from(svg, 'utf8').toString('base64')}`;
  }

  async function generateThumbnailPackageInternal(params: {
    contentType?: 'article' | 'tutorial';
    title: string;
    topic?: string;
    summary?: string;
    category?: string;
    focusKeyword?: string;
    targetAudience?: string;
    primarySubject?: string;
    toolsOrObjects?: string;
    headlineOverride?: string;
    showHeadlineOverlay?: boolean;
    variationSeed?: number;
    skipExternalRaster?: boolean;
  }) {
    const variationSeed = Number(params.variationSeed) || 1;
    const cacheKey = JSON.stringify({
      t: params.title.trim().toLowerCase(),
      c: (params.category || '').trim().toLowerCase(),
      h: (params.headlineOverride || '').trim().toLowerCase(),
      s: variationSeed,
      skip: Boolean(params.skipExternalRaster),
    });

    const cached = thumbnailResponseCache.get(cacheKey);
    if (cached && cached.expiresAt > Date.now()) {
      return cached.payload;
    }

    const { analysis, analysisSource } = await analyzeContentForThumbnailInternal(params);
    const svgBackdropDataUrl = buildStudioSvgThumbnailDataUrl(analysis, false);

    let rasterImageDataUrl: string | null = null;
    let providerUsed = 'studio-canvas-1280x720';
    let providerLabel = 'Studio Grafis Editorial 1280×720 (Gratis Tanpa Batas)';
    let limitNotice =
      'Dirender otomatis di resolusi 1280×720 (16:9) WebP/PNG menggunakan Studio Grafis Editorial gratis tanpa batas kuota.';

    if (!params.skipExternalRaster) {
      const hfToken = process.env.HF_TOKEN || process.env.HUGGINGFACE_API_KEY;
      if (hfToken) {
        try {
          const hfRes = await fetch(
            'https://router.huggingface.co/hf-inference/models/black-forest-labs/FLUX.1-schnell',
            {
              method: 'POST',
              headers: {
                Authorization: `Bearer ${hfToken}`,
                'Content-Type': 'application/json',
              },
              body: JSON.stringify({
                inputs: analysis.imagePrompt,
                parameters: { width: 1280, height: 720 },
              }),
              signal: AbortSignal.timeout(4800),
            }
          );
          const cType = hfRes.headers.get('content-type') || '';
          if (hfRes.ok && cType.startsWith('image/')) {
            const buf = Buffer.from(await hfRes.arrayBuffer());
            if (buf.byteLength > 2000) {
              rasterImageDataUrl = `data:${cType};base64,${buf.toString('base64')}`;
              providerUsed = 'huggingface-flux-schnell';
              providerLabel = 'Hugging Face Free Inference (FLUX.1-schnell) + 1280×720 Compositor';
              limitNotice = 'Menggunakan kuota gratis Hugging Face Inference API + komposisi 1280×720 lokal.';
            }
          }
        } catch (hfErr: any) {
          console.warn('[Vercel API] HF free inference fallback:', hfErr?.message || hfErr);
        }
      }

      if (!rasterImageDataUrl) {
        try {
          const pollUrl = `https://image.pollinations.ai/prompt/${encodeURIComponent(analysis.imagePrompt)}?width=1280&height=720&nologo=true&seed=${variationSeed}&model=flux`;
          const pollRes = await fetch(pollUrl, {
            signal: AbortSignal.timeout(3800),
          });
          const pType = pollRes.headers.get('content-type') || '';
          if (pollRes.ok && pType.startsWith('image/')) {
            const buf = Buffer.from(await pollRes.arrayBuffer());
            if (buf.byteLength > 2000) {
              rasterImageDataUrl = `data:${pType};base64,${buf.toString('base64')}`;
              providerUsed = 'pollinations-public-free';
              providerLabel = 'Public Free AI Image Proxy (Flux) + 1280×720 Compositor';
              limitNotice = 'Menggunakan layanan AI gambar publik gratis tanpa biaya langganan.';
            }
          }
        } catch (pollErr: any) {
          console.warn('[Vercel API] Public free image proxy timed out/unavailable, using Studio fallback:', pollErr?.message || pollErr);
        }
      }
    }

    const resultPayload = {
      success: true,
      analysis,
      analysisSource,
      rasterImageDataUrl,
      svgFallbackDataUrl: svgBackdropDataUrl,
      providerUsed,
      providerLabel,
      isFreeTier: true,
      limitNotice,
      variationSeed,
    };

    if (thumbnailResponseCache.size >= 25) {
      const oldestKey = thumbnailResponseCache.keys().next().value;
      if (oldestKey) thumbnailResponseCache.delete(oldestKey);
    }
    thumbnailResponseCache.set(cacheKey, {
      expiresAt: Date.now() + 5 * 60_000,
      payload: resultPayload,
    });

    return resultPayload;
  }

  // 5. AI GENERATOR FOR TUTORIALS
  if (path === '/api/ai/generate-tutorial' && req.method === 'POST') {
    const body = parseJsonBody(req.body) || {};
    const {
      topic,
      category = 'Pemecahan Masalah Komputer',
      difficulty = 'Pemula',
      customTitle,
      targetAudience,
      tutorialGoal,
      deviceType,
      operatingSystem,
      softwareTools,
      softwareVersion,
      lengthPreference,
    } = body;
    if (!topic || typeof topic !== 'string' || !topic.trim()) {
      return sendError(res, 400, 'Topik tutorial IT wajib diisi.');
    }
    const { tutorial, source } = await generateTutorialInternal({
      topic,
      category,
      difficulty,
      customTitle,
      targetAudience,
      tutorialGoal,
      deviceType,
      operatingSystem,
      softwareTools,
      softwareVersion,
      lengthPreference,
    });
    return res.status(200).json({ success: true, tutorial, source });
  }

  // 6. AI GENERATOR FOR ARTICLES
  if (path === '/api/ai/generate-article' && req.method === 'POST') {
    const body = parseJsonBody(req.body) || {};
    const {
      topic,
      category = 'Tren Teknologi',
      authorName,
      customTitle,
      targetAudience,
      articleGoal,
      articleType,
      wordCountTarget,
      focusKeyword,
      supportingKeywords,
      referencesInput,
    } = body;
    if (!topic || typeof topic !== 'string' || !topic.trim()) {
      return sendError(res, 400, 'Topik artikel IT wajib diisi.');
    }
    const { article, source } = await generateArticleInternal({
      topic,
      category,
      authorName,
      customTitle,
      targetAudience,
      articleGoal,
      articleType,
      wordCountTarget,
      focusKeyword,
      supportingKeywords,
      referencesInput,
    });
    return res.status(200).json({ success: true, article, source });
  }

  // 7. AI GENERATOR FOR CATEGORY-SPECIFIC TOPICS
  if (path === '/api/ai/generate-topics' && req.method === 'POST') {
    const body = parseJsonBody(req.body) || {};
    const {
      type = 'article',
      category = 'Tren Teknologi',
      difficulty = 'Pemula',
      count = 5,
      excludeTopics = [],
    } = body;

    const safeType: 'article' | 'tutorial' = type === 'tutorial' ? 'tutorial' : 'article';
    const result = await generateTopicsInternal({
      type: safeType,
      category,
      difficulty,
      count,
      excludeTopics,
    });

    return res.status(200).json({
      success: true,
      topics: result.topics,
      category,
      type: safeType,
      source: result.source,
    });
  }

  // 7.5. AI THUMBNAIL PROVIDER STATUS & AVAILABILITY CHECK
  if (path === '/api/ai/thumbnail-status' && req.method === 'GET') {
    return res.status(200).json({
      success: true,
      ...getThumbnailProvidersStatus(),
    });
  }

  // 7.6. AI AUTOMATIC THUMBNAIL GENERATOR ENDPOINT
  if (path === '/api/ai/generate-thumbnail' && req.method === 'POST') {
    const body = parseJsonBody(req.body) || {};
    const rawTitle = String(body.title || body.topic || '').trim();
    if (!rawTitle) {
      return sendError(res, 400, 'Judul atau topik artikel/tutorial wajib tersedia untuk analisis thumbnail.');
    }

    try {
      const pkg = await generateThumbnailPackageInternal({
        contentType: body.contentType === 'tutorial' ? 'tutorial' : 'article',
        title: rawTitle,
        topic: body.topic,
        summary: body.summary,
        category: body.category,
        focusKeyword: body.focusKeyword,
        targetAudience: body.targetAudience,
        primarySubject: body.primarySubject,
        toolsOrObjects: body.toolsOrObjects,
        headlineOverride: body.headlineOverride,
        showHeadlineOverlay: body.showHeadlineOverlay !== false,
        variationSeed: Number(body.variationSeed) || 1,
        skipExternalRaster: Boolean(body.skipExternalRaster),
      });
      return res.status(200).json(pkg);
    } catch (err: any) {
      console.error('[Vercel API] Thumbnail generation failed:', err);
      return sendError(res, 500, `Gagal menyiapkan thumbnail otomatis: ${err?.message || 'Internal Error'}`);
    }
  }

  // 8. FULL AI AUTOPILOT ENDPOINT (Promote Scheduled + Auto-Pick Topic + Generate + Publish Live to Supabase)
  if (path === '/api/ai/autopilot' && (req.method === 'GET' || req.method === 'POST')) {
    const { isConfigured } = getSupabaseConfig();
    if (!isConfigured) {
      return sendError(res, 503, 'Database Supabase belum dikonfigurasi.');
    }

    const body = req.method === 'POST' ? parseJsonBody(req.body) || {} : {};
    const forceRun =
      body?.force === true || requestUrl.searchParams.get('force') === 'true';

    try {
      const existingContent = await readContent();
      if (!existingContent || typeof existingContent !== 'object') {
        return sendError(
          res,
          400,
          'Snapshot site_content_v2 belum tersedia di Supabase. Simpan data awal terlebih dahulu.'
        );
      }

      const nowMs = Date.now();
      const nowIso = new Date(nowMs).toISOString();
      const todayLabel = new Date(nowMs).toLocaleDateString('id-ID', {
        day: '2-digit',
        month: 'short',
        year: 'numeric',
      });

      // Step A: Automatically promote any due scheduled posts in Supabase
      let promotedCount = 0;
      const promoteList = (items: any[]) =>
        (Array.isArray(items) ? items : []).map((item: any) => {
          if (item?.publishStatus === 'scheduled' && item?.scheduledAt) {
            const targetMs = new Date(item.scheduledAt).getTime();
            if (!Number.isNaN(targetMs) && targetMs <= nowMs) {
              promotedCount += 1;
              return {
                ...item,
                publishStatus: 'published',
                publishedDate: todayLabel,
                scheduledAt: undefined,
              };
            }
          }
          return item;
        });

      const nextTutorialsBase = promoteList(existingContent.tutorials);
      const nextArticlesBase = promoteList(existingContent.articles);

      const currentAutopilot = {
        enabled: false,
        contentType: 'alternate',
        intervalHours: 24,
        articleCategory: 'Semua',
        tutorialCategory: 'Semua',
        tutorialDifficulty: 'Pemula',
        autoPickTopic: true,
        totalAutoPosted: 0,
        history: [],
        ...(existingContent.aiAutopilot || {}),
        ...(body?.config || {}),
      };

      const intervalHours = Math.max(Number(currentAutopilot.intervalHours) || 24, 1);
      const lastRunMs = currentAutopilot.lastRunAt ? new Date(currentAutopilot.lastRunAt).getTime() : 0;
      const nextRunMs = currentAutopilot.nextRunAt ? new Date(currentAutopilot.nextRunAt).getTime() : 0;

      const recentlyRan = !forceRun && lastRunMs > 0 && nowMs - lastRunMs < 30_000;
      const notDueYet = !forceRun && nextRunMs > 0 && nowMs < nextRunMs;

      if (!forceRun && (!currentAutopilot.enabled || recentlyRan || notDueYet)) {
        if (promotedCount > 0) {
          const promotedPayload = {
            ...existingContent,
            tutorials: nextTutorialsBase,
            articles: nextArticlesBase,
            aiAutopilot: currentAutopilot,
          };
          await supabaseRequest('site_content', {
            method: 'POST',
            headers: { Prefer: 'resolution=merge-duplicates,return=minimal' },
            body: JSON.stringify({
              key: contentKey,
              value: promotedPayload,
              updated_at: nowIso,
            }),
          });
        }
        return res.status(200).json({
          success: true,
          ran: false,
          promotedScheduledCount: promotedCount,
          reason: !currentAutopilot.enabled
            ? 'Auto-Pilot dalam status nonaktif.'
            : 'Belum mencapai jadwal eksekusi berikutnya.',
          nextRunAt: currentAutopilot.nextRunAt || null,
          aiAutopilot: currentAutopilot,
        });
      }

      // Step B: Decide target type ('article' or 'tutorial')
      const targetType: 'article' | 'tutorial' =
        currentAutopilot.contentType === 'article'
          ? 'article'
          : currentAutopilot.contentType === 'tutorial'
          ? 'tutorial'
          : currentAutopilot.lastCreatedType === 'article'
          ? 'tutorial'
          : 'article';

      // Step C: Choose balanced category
      const validPool = targetType === 'article' ? ARTICLE_CATEGORIES : TUTORIAL_CATEGORIES;
      const configuredCat =
        targetType === 'article' ? currentAutopilot.articleCategory : currentAutopilot.tutorialCategory;
      let chosenCategory = configuredCat;
      if (!configuredCat || configuredCat === 'Semua' || !validPool.includes(configuredCat)) {
        const recentHistory = Array.isArray(currentAutopilot.history) ? currentAutopilot.history : [];
        const recentCats = recentHistory
          .filter((h: any) => h?.type === targetType)
          .slice(0, validPool.length - 1)
          .map((h: any) => h.category);
        const candidates = validPool.filter((c) => !recentCats.includes(c));
        const pool = candidates.length > 0 ? candidates : validPool;
        chosenCategory = pool[Math.floor(Math.random() * pool.length)];
      }

      const existingItems = targetType === 'article' ? nextArticlesBase : nextTutorialsBase;
      const excludeTitles = existingItems.map((i: any) => String(i?.title || '').trim()).filter(Boolean);

      // Step D: Auto-pick topic & generate full content
      const { topics } = await generateTopicsInternal({
        type: targetType,
        category: chosenCategory,
        difficulty: currentAutopilot.tutorialDifficulty || 'Pemula',
        count: 3,
        excludeTopics: excludeTitles,
      });

      const chosenTopic = topics[0] || `Panduan Praktis ${chosenCategory} Terbaru`;
      let generatedItem: Record<string, any>;
      let source: string;

      if (targetType === 'article') {
        const resArt = await generateArticleInternal({
          topic: chosenTopic,
          category: chosenCategory,
          authorName: existingContent.profile?.name || 'Risa Kurniawan',
        });
        generatedItem = resArt.article;
        source = resArt.source;
      } else {
        const resTut = await generateTutorialInternal({
          topic: chosenTopic,
          category: chosenCategory,
          difficulty: currentAutopilot.tutorialDifficulty || 'Pemula',
        });
        generatedItem = resTut.tutorial;
        source = resTut.source;
      }

      // Ensure unique slug
      const baseSlug = String(generatedItem.slug || slugify(generatedItem.title) || `ai-${nowMs}`);
      const slugCollision = existingItems.some((i: any) => i?.slug === baseSlug);
      if (slugCollision) {
        generatedItem.slug = `${baseSlug}-${String(nowMs).slice(-4)}`;
      }

      // Automatically generate bespoke category-matched 1280x720 thumbnail for unattended Auto-Pilot posts
      let hasAttachedThumbnail = false;
      try {
        const toolsOrTags =
          targetType === 'tutorial'
            ? Array.isArray(generatedItem.toolsNeeded)
              ? generatedItem.toolsNeeded.join(', ')
              : ''
            : Array.isArray(generatedItem.tags)
            ? generatedItem.tags.join(', ')
            : '';

        const { analysis } = await analyzeContentForThumbnailInternal({
          contentType: targetType,
          title: generatedItem.title,
          topic: chosenTopic,
          summary: generatedItem.summary,
          category: chosenCategory,
          focusKeyword: generatedItem.focusKeyword,
          targetAudience:
            targetType === 'tutorial'
              ? currentAutopilot.tutorialDifficulty || 'Pemula'
              : 'Umum & Praktisi IT',
          toolsOrObjects: toolsOrTags,
        });
        generatedItem.thumbnail = buildStudioSvgThumbnailDataUrl(analysis, true);
        generatedItem.thumbnailHeadline = analysis.shortHeadline;
        generatedItem.thumbnailVisualConcept = analysis.visualConcept;
        generatedItem.imageAltText = generatedItem.imageAltText || analysis.altText;
        hasAttachedThumbnail = true;
      } catch (thumbErr) {
        console.warn('[Vercel API] Autopilot thumbnail auto-attach skipped:', thumbErr);
      }

      const logEntry = {
        id: `log-${nowMs}`,
        ranAt: nowIso,
        type: targetType,
        title: generatedItem.title,
        category: chosenCategory,
        source,
        hasThumbnail: hasAttachedThumbnail,
        status: 'published',
      };

      const nextRunAt = new Date(nowMs + intervalHours * 3600_000).toISOString();
      const nextAutopilot = {
        ...currentAutopilot,
        lastRunAt: nowIso,
        nextRunAt,
        lastCreatedType: targetType,
        totalAutoPosted: (Number(currentAutopilot.totalAutoPosted) || 0) + 1,
        lastPostedTitle: generatedItem.title,
        history: [logEntry, ...(Array.isArray(currentAutopilot.history) ? currentAutopilot.history : [])].slice(0, 15),
      };

      const updatedContent = {
        ...existingContent,
        tutorials: targetType === 'tutorial' ? [generatedItem, ...nextTutorialsBase] : nextTutorialsBase,
        articles: targetType === 'article' ? [generatedItem, ...nextArticlesBase] : nextArticlesBase,
        aiAutopilot: nextAutopilot,
      };

      // Persist atomically to Supabase (passwords already preserved in existingContent)
      await supabaseRequest('site_content', {
        method: 'POST',
        headers: { Prefer: 'resolution=merge-duplicates,return=minimal' },
        body: JSON.stringify({
          key: contentKey,
          value: updatedContent,
          updated_at: nowIso,
        }),
      });
      updateSeoContentCache(updatedContent, nowIso);

      return res.status(200).json({
        success: true,
        ran: true,
        type: targetType,
        item: generatedItem,
        source,
        promotedScheduledCount: promotedCount,
        aiAutopilot: nextAutopilot,
        content: sanitizeContentForPublic(updatedContent),
        message: `${targetType === 'article' ? 'Artikel' : 'Tutorial'} "${generatedItem.title}" berhasil dibuat & diterbitkan otomatis ke Supabase!`,
      });
    } catch (err: any) {
      console.error('[Vercel API] Autopilot execution failed:', err);
      return sendError(res, 500, `Auto-Pilot AI gagal dieksekusi: ${err?.message || 'Internal Server Error'}`);
    }
  }

  return sendError(res, 404, `API route "${path}" tidak ditemukan.`);
}
