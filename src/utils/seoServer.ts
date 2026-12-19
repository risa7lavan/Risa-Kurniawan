import { projectsData as defaultProjects } from '../data/projects';
import { tutorialsData as defaultTutorials } from '../data/tutorials';
import { articlesData as defaultArticles } from '../data/articles';
import { servicesData as defaultServices } from '../data/services';
import { profileData as defaultProfile } from '../data/profile';
import { isContentPublished } from './publishing';

export const SITE_URL = 'https://risakurniawan.web.id';
export const DEFAULT_OG_IMAGE = `${SITE_URL}/images/hero_creative_workspace_1793775537391.jpg`;

export interface ServerSeoResult {
  statusCode: number;
  path: string;
  title: string;
  description: string;
  canonicalUrl: string;
  robots: string;
  ogType: 'website' | 'article';
  image: string;
  brandTitle: string;
  jsonLd: Record<string, unknown>;
  noscriptHtml: string;
}

const MONTH_MAP: Record<string, string> = {
  jan: '01',
  januari: '01',
  january: '01',
  feb: '02',
  februari: '02',
  february: '02',
  mar: '03',
  maret: '03',
  march: '03',
  apr: '04',
  april: '04',
  mei: '05',
  may: '05',
  jun: '06',
  juni: '06',
  june: '06',
  jul: '07',
  juli: '07',
  july: '07',
  agu: '08',
  ags: '08',
  agustus: '08',
  aug: '08',
  august: '08',
  sep: '09',
  sept: '09',
  september: '09',
  okt: '10',
  oktober: '10',
  oct: '10',
  october: '10',
  nov: '11',
  november: '11',
  des: '12',
  desember: '12',
  dec: '12',
  december: '12',
};

export function formatIsoDateForSitemap(dateInput?: string, fallbackIso?: string): string {
  const fallback =
    fallbackIso && /^\d{4}-\d{2}-\d{2}/.test(fallbackIso)
      ? fallbackIso.slice(0, 10)
      : new Date().toISOString().slice(0, 10);

  if (!dateInput || typeof dateInput !== 'string') return fallback;
  const trimmed = dateInput.trim();
  if (!trimmed) return fallback;

  if (/^\d{4}-\d{2}-\d{2}/.test(trimmed)) {
    return trimmed.slice(0, 10);
  }

  // Match Indonesian/English readable dates like "15 Okt 2024" or "2 Jan 2025"
  const match = trimmed.match(/^(\d{1,2})\s+([a-zA-Z]+)\s+(\d{4})$/);
  if (match) {
    const day = match[1].padStart(2, '0');
    const month = MONTH_MAP[match[2].toLowerCase()];
    const year = match[3];
    if (month) {
      return `${year}-${month}-${day}`;
    }
  }

  const parsed = new Date(trimmed);
  if (!Number.isNaN(parsed.getTime())) {
    return parsed.toISOString().slice(0, 10);
  }

  return fallback;
}

export function escapeXml(value: unknown): string {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

export function escapeHtml(value: unknown): string {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function toSafeOgImageUrl(imgPath?: string): string {
  if (!imgPath || typeof imgPath !== 'string') return DEFAULT_OG_IMAGE;
  const trimmed = imgPath.trim();
  if (!trimmed || trimmed.startsWith('data:') || trimmed.startsWith('javascript:')) {
    return DEFAULT_OG_IMAGE;
  }
  const normalizedLegacy = trimmed.replace(
    /^https?:\/\/(?:risakurniawan\.vercel\.app|www\.risakurniawan\.web\.id|risakurniawan\.web\.id|rkurniawan\.my\.id|www\.rkurniawan\.my\.id)(?=\/|$)/i,
    SITE_URL
  );
  if (normalizedLegacy.startsWith('https://') || normalizedLegacy.startsWith('http://')) {
    return normalizedLegacy;
  }
  return `${SITE_URL}${normalizedLegacy.startsWith('/') ? '' : '/'}${normalizedLegacy}`;
}

function safeJsonLdString(jsonObj: Record<string, unknown>): string {
  return JSON.stringify(jsonObj)
    .replace(/</g, '\\u003c')
    .replace(/>/g, '\\u003e')
    .replace(/&/g, '\\u0026');
}

function normalizeRoutePath(rawPath: string): string {
  const withoutQuery = String(rawPath || '/').split('?')[0].split('#')[0];
  const collapsed = withoutQuery.replace(/\/+/g, '/');
  const trimmed = collapsed.replace(/\/+$/, '');
  if (!trimmed || trimmed === '/index.html') return '/';
  return trimmed;
}

export function buildDynamicSitemapXml(content: any | null, contentUpdatedAt?: string | null): string {
  const nowMs = Date.now();
  const todayIso = new Date(nowMs).toISOString().slice(0, 10);
  const globalLastMod = formatIsoDateForSitemap(contentUpdatedAt || undefined, todayIso);

  const rawProjects =
    Array.isArray(content?.projects) && content.projects.length > 0
      ? content.projects
      : defaultProjects;
  const rawTutorials =
    Array.isArray(content?.tutorials) && content.tutorials.length > 0
      ? content.tutorials
      : defaultTutorials;
  const rawArticles =
    Array.isArray(content?.articles) && content.articles.length > 0
      ? content.articles
      : defaultArticles;

  const publishedProjects = rawProjects.filter(
    (p: any) => p && p.slug && p.publishStatus !== 'archived'
  );
  const publishedTutorials = rawTutorials.filter(
    (t: any) => t && t.slug && isContentPublished(t, nowMs)
  );
  const publishedArticles = rawArticles.filter(
    (a: any) => a && a.slug && isContentPublished(a, nowMs)
  );

  type SitemapEntry = {
    loc: string;
    lastmod: string;
    changefreq: 'daily' | 'weekly' | 'monthly';
    priority: string;
  };

  const entries: SitemapEntry[] = [
    { loc: `${SITE_URL}/`, lastmod: globalLastMod, changefreq: 'weekly', priority: '1.0' },
    { loc: `${SITE_URL}/projects`, lastmod: globalLastMod, changefreq: 'weekly', priority: '0.9' },
    { loc: `${SITE_URL}/services`, lastmod: globalLastMod, changefreq: 'weekly', priority: '0.9' },
    { loc: `${SITE_URL}/tutorials`, lastmod: globalLastMod, changefreq: 'weekly', priority: '0.9' },
    { loc: `${SITE_URL}/articles`, lastmod: globalLastMod, changefreq: 'daily', priority: '0.9' },
    { loc: `${SITE_URL}/designs`, lastmod: globalLastMod, changefreq: 'monthly', priority: '0.7' },
    { loc: `${SITE_URL}/about`, lastmod: globalLastMod, changefreq: 'monthly', priority: '0.8' },
    { loc: `${SITE_URL}/contact`, lastmod: globalLastMod, changefreq: 'monthly', priority: '0.8' },
  ];

  for (const project of publishedProjects) {
    entries.push({
      loc: `${SITE_URL}/project/${encodeURIComponent(String(project.slug))}`,
      lastmod: formatIsoDateForSitemap(project.updatedDate || project.publishedDate, globalLastMod),
      changefreq: 'monthly',
      priority: '0.7',
    });
  }

  for (const tutorial of publishedTutorials) {
    entries.push({
      loc: `${SITE_URL}/tutorial/${encodeURIComponent(String(tutorial.slug))}`,
      lastmod: formatIsoDateForSitemap(tutorial.updatedDate || tutorial.publishedDate || tutorial.scheduledAt, globalLastMod),
      changefreq: 'monthly',
      priority: '0.8',
    });
  }

  for (const article of publishedArticles) {
    entries.push({
      loc: `${SITE_URL}/article/${encodeURIComponent(String(article.slug))}`,
      lastmod: formatIsoDateForSitemap(article.updatedDate || article.publishedDate || article.scheduledAt, globalLastMod),
      changefreq: 'monthly',
      priority: '0.8',
    });
  }

  const seenLocs = new Set<string>();
  const uniqueEntries = entries.filter((entry) => {
    if (seenLocs.has(entry.loc)) return false;
    seenLocs.add(entry.loc);
    return true;
  });

  const urlBlocks = uniqueEntries
    .map(
      (u) => `  <url>
    <loc>${escapeXml(u.loc)}</loc>
    <lastmod>${escapeXml(u.lastmod)}</lastmod>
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

function buildNavLinksHtml(): string {
  return `      <nav aria-label="Navigasi Halaman Utama">
        <ul>
          <li><a href="/">Beranda</a></li>
          <li><a href="/about">Tentang Risa Kurniawan</a></li>
          <li><a href="/services">Jasa &amp; Layanan IT</a></li>
          <li><a href="/projects">Portofolio Proyek Website</a></li>
          <li><a href="/tutorials">Tutorial &amp; Dokumentasi IT Support</a></li>
          <li><a href="/articles">Artikel &amp; Wawasan Teknologi</a></li>
          <li><a href="/designs">Galeri Desain</a></li>
          <li><a href="/contact">Hubungi Saya</a></li>
        </ul>
      </nav>`;
}

export function resolvePageSeoMetadata(
  rawPath: string,
  content: any | null,
  hasLoadedData = true
): ServerSeoResult {
  const cleanPath = normalizeRoutePath(rawPath);
  const nowMs = Date.now();

  const profile = content?.profile || defaultProfile;
  const projects =
    Array.isArray(content?.projects) && content.projects.length > 0
      ? content.projects.filter((p: any) => p && p.publishStatus !== 'archived')
      : defaultProjects;
  const services =
    Array.isArray(content?.services) && content.services.length > 0
      ? content.services
      : defaultServices;
  const tutorials = (
    Array.isArray(content?.tutorials) && content.tutorials.length > 0
      ? content.tutorials
      : defaultTutorials
  ).filter((t: any) => t && isContentPublished(t, nowMs));
  const articles = (
    Array.isArray(content?.articles) && content.articles.length > 0
      ? content.articles
      : defaultArticles
  ).filter((a: any) => a && isContentPublished(a, nowMs));

  const ownerName = profile.name || 'Risa Kurniawan';
  const brandTitle = profile.name || 'Risa Kurniawan';
  const defaultDesc =
    'Website resmi Risa Kurniawan (risakurniawan.web.id) — Web Developer berbantuan AI, IT Support Specialist, dan Data Entry profesional di Indonesia. Jelajahi portofolio, tutorial IT, dan layanan jasa.';

  const socialUrls =
    Array.isArray(profile.socialMedia) && profile.socialMedia.length > 0
      ? profile.socialMedia.map((s: any) => s.url).filter(Boolean)
      : [profile.githubUrl, profile.linkedinUrl, profile.instagramUrl, profile.telegramUrl].filter(Boolean);

  const personEntity: Record<string, unknown> = {
    '@type': 'Person',
    '@id': `${SITE_URL}/#person`,
    name: ownerName,
    givenName: 'Risa',
    familyName: 'Kurniawan',
    alternateName: ['R. Kurniawan', `${ownerName} Web Developer`, `${ownerName} IT Support`],
    url: `${SITE_URL}/`,
    mainEntityOfPage: { '@id': `${SITE_URL}/#profilepage` },
    image: toSafeOgImageUrl(profile.avatarUrl || profile.heroImageUrl),
    jobTitle: profile.roleTitle || 'Web Developer · IT Support Specialist · Data Entry Specialist',
    description: profile.aboutShort || defaultDesc,
    email: profile.email ? `mailto:${profile.email}` : 'mailto:risa7lavan@gmail.com',
    telephone: profile.phone || '+6281297770752',
    nationality: {
      '@type': 'Country',
      name: 'Indonesia',
    },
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
    title = `Panel Admin — ${brandTitle}`;
    description = 'Dashboard pengelolaan konten website.';
    robots = 'noindex, nofollow';
    noscriptExtra = `<p>${escapeHtml(description)}</p>`;
  } else if (cleanPath === '/projects') {
    title = `Portofolio Proyek Website — ${ownerName}`;
    description = `Kumpulan proyek pembuatan website modern, e-commerce, dan sistem informasi web yang dibangun oleh ${ownerName}.`;
    graph.push(personEntity, {
      '@type': 'CollectionPage',
      url: `${SITE_URL}/projects`,
      name: title,
      description,
      isPartOf: { '@id': `${SITE_URL}/#website` },
    });
    noscriptExtra = `<ul>${projects
      .slice(0, 12)
      .map(
        (p: any) =>
          `<li><a href="/project/${encodeURIComponent(p.slug)}">${escapeHtml(p.title)}</a> — ${escapeHtml(p.shortDescription)}</li>`
      )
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
          url: `${SITE_URL}${path}`,
          image,
          author: { '@id': `${SITE_URL}/#person` },
          keywords: Array.isArray(project.techStack) ? project.techStack.join(', ') : '',
          dateCreated: project.year,
        },
        {
          '@type': 'BreadcrumbList',
          itemListElement: [
            { '@type': 'ListItem', position: 1, name: 'Beranda', item: `${SITE_URL}/` },
            { '@type': 'ListItem', position: 2, name: 'Proyek Web', item: `${SITE_URL}/projects` },
            { '@type': 'ListItem', position: 3, name: project.title, item: `${SITE_URL}${path}` },
          ],
        }
      );
      noscriptExtra = `<article><p>${escapeHtml(project.fullDescription || description)}</p></article>`;
    } else {
      statusCode = hasLoadedData ? 404 : 200;
      path = `/project/${encodeURIComponent(slug)}`;
      title = `Proyek Tidak Ditemukan — ${ownerName}`;
      description = 'Halaman proyek yang Anda cari tidak tersedia atau telah diarsipkan.';
      robots = 'noindex, follow';
      noscriptExtra = `<p>${escapeHtml(description)}</p>`;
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
        provider: { '@id': `${SITE_URL}/#person` },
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
          { '@type': 'ListItem', position: 1, name: 'Beranda', item: `${SITE_URL}/` },
          { '@type': 'ListItem', position: 2, name: 'Jasa & Layanan', item: `${SITE_URL}/services` },
        ],
      }
    );
    noscriptExtra = `<ul>${activeServices
      .map((s: any) => `<li><strong>${escapeHtml(s.title)}</strong>: ${escapeHtml(s.shortDescription)}</li>`)
      .join('')}</ul>`;
  } else if (cleanPath === '/tutorials') {
    title = `Panduan & Tutorial IT Support Praktis — ${ownerName}`;
    description = `Dokumentasi langkah demi langkah solusi teknis IT Support: instalasi Windows, troubleshooting Wi-Fi, BSOD, dan perawatan SSD oleh ${ownerName}.`;
    graph.push(personEntity, {
      '@type': 'CollectionPage',
      url: `${SITE_URL}/tutorials`,
      name: title,
      description,
    });
    noscriptExtra = `<ul>${tutorials
      .slice(0, 25)
      .map(
        (t: any) =>
          `<li><a href="/tutorial/${encodeURIComponent(t.slug)}">${escapeHtml(t.title)}</a> — ${escapeHtml(t.summary)}</li>`
      )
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
            { '@type': 'ListItem', position: 1, name: 'Beranda', item: `${SITE_URL}/` },
            { '@type': 'ListItem', position: 2, name: 'Tutorial IT', item: `${SITE_URL}/tutorials` },
            { '@type': 'ListItem', position: 3, name: tutorial.title, item: `${SITE_URL}${path}` },
          ],
        }
      );
      if (Array.isArray(tutorial.faqs) && tutorial.faqs.length > 0) {
        graph.push({
          '@type': 'FAQPage',
          mainEntity: tutorial.faqs.map((faq: any) => ({
            '@type': 'Question',
            name: faq.question,
            acceptedAnswer: {
              '@type': 'Answer',
              text: faq.answer,
            },
          })),
        });
      }
      const stepsHtml = Array.isArray(tutorial.steps)
        ? `<ol>${tutorial.steps
            .map((s: any) => `<li><h2>${escapeHtml(s.title)}</h2><p>${escapeHtml(s.description)}</p></li>`)
            .join('')}</ol>`
        : '';
      noscriptExtra = `<article><p>${escapeHtml(tutorial.introduction || tutorial.summary || description)}</p>${stepsHtml}</article>`;
    } else {
      statusCode = hasLoadedData ? 404 : 200;
      path = `/tutorial/${encodeURIComponent(slug)}`;
      title = `Tutorial Tidak Ditemukan — ${ownerName}`;
      description = 'Tutorial IT yang Anda cari tidak tersedia atau telah diarsipkan.';
      robots = 'noindex, follow';
      noscriptExtra = `<p>${escapeHtml(description)}</p>`;
    }
  } else if (cleanPath === '/articles') {
    title = `Artikel & Wawasan Teknologi IT — ${ownerName}`;
    description = `Artikel mendalam seputar perkembangan teknologi AI, panduan keamanan siber, perbandingan hardware, dan tips produktivitas IT oleh ${ownerName}.`;
    graph.push(personEntity, {
      '@type': 'Blog',
      url: `${SITE_URL}/articles`,
      name: title,
      description,
      author: { '@id': `${SITE_URL}/#person` },
    });
    noscriptExtra = `<ul>${articles
      .slice(0, 25)
      .map(
        (a: any) =>
          `<li><a href="/article/${encodeURIComponent(a.slug)}">${escapeHtml(a.title)}</a> — ${escapeHtml(a.summary)}</li>`
      )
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
          url: `${SITE_URL}${path}`,
          author: { '@id': `${SITE_URL}/#person` },
          publisher: { '@id': `${SITE_URL}/#person` },
          keywords: combinedKeywords.join(', '),
        },
        {
          '@type': 'BreadcrumbList',
          itemListElement: [
            { '@type': 'ListItem', position: 1, name: 'Beranda', item: `${SITE_URL}/` },
            { '@type': 'ListItem', position: 2, name: 'Artikel', item: `${SITE_URL}/articles` },
            { '@type': 'ListItem', position: 3, name: article.title, item: `${SITE_URL}${path}` },
          ],
        }
      );
      if (Array.isArray(article.faqs) && article.faqs.length > 0) {
        graph.push({
          '@type': 'FAQPage',
          mainEntity: article.faqs.map((faq: any) => ({
            '@type': 'Question',
            name: faq.question,
            acceptedAnswer: {
              '@type': 'Answer',
              text: faq.answer,
            },
          })),
        });
      }
      const sectionsHtml = Array.isArray(article.sections)
        ? article.sections
            .map(
              (sec: any) =>
                `<section><h2>${escapeHtml(sec.heading)}</h2>${(Array.isArray(sec.paragraphs) ? sec.paragraphs : [])
                  .map((p: string) => `<p>${escapeHtml(p)}</p>`)
                  .join('')}</section>`
            )
            .join('')
        : '';
      noscriptExtra = `<article><p>${escapeHtml(article.summary || description)}</p>${sectionsHtml}</article>`;
    } else {
      statusCode = hasLoadedData ? 404 : 200;
      path = `/article/${encodeURIComponent(slug)}`;
      title = `Artikel Tidak Ditemukan — ${ownerName}`;
      description = 'Artikel yang Anda cari tidak tersedia atau telah diarsipkan.';
      robots = 'noindex, follow';
      noscriptExtra = `<p>${escapeHtml(description)}</p>`;
    }
  } else if (cleanPath === '/designs') {
    title = `Galeri Desain & Identitas Visual — ${ownerName}`;
    description = `Eksplorasi desain visual, poster tipografi Swiss, dan sistem identitas merek oleh ${ownerName}.`;
    graph.push(personEntity, {
      '@type': 'CollectionPage',
      url: `${SITE_URL}/designs`,
      name: title,
      description,
    });
  } else if (cleanPath === '/about') {
    title = `${ownerName} — Profil Resmi, Keahlian & Perjalanan Karier`;
    description = `Kenali profil lengkap ${ownerName} (${profile.roleTitle}): latar belakang teknis, matriks keahlian web development, IT Support, dan data entry.`;
    graph.push(
      personEntity,
      {
        '@type': 'ProfilePage',
        url: `${SITE_URL}/about`,
        name: title,
        mainEntity: { '@id': `${SITE_URL}/#person` },
      },
      {
        '@type': 'BreadcrumbList',
        itemListElement: [
          { '@type': 'ListItem', position: 1, name: 'Beranda', item: `${SITE_URL}/` },
          { '@type': 'ListItem', position: 2, name: 'Tentang', item: `${SITE_URL}/about` },
        ],
      }
    );
    noscriptExtra = Array.isArray(profile.aboutFull)
      ? profile.aboutFull.map((p: string) => `<p>${escapeHtml(p)}</p>`).join('')
      : '';
  } else if (cleanPath === '/contact') {
    title = `Hubungi ${ownerName} — Konsultasi Web, IT Support & Data Entry`;
    description = `Konsultasikan kebutuhan pembuatan website, perbaikan komputer/jaringan IT Support, atau jasa entri data dengan ${ownerName} via WhatsApp atau email.`;
    graph.push(
      personEntity,
      {
        '@type': 'ContactPage',
        url: `${SITE_URL}/contact`,
        name: title,
        description,
        mainEntity: { '@id': `${SITE_URL}/#person` },
      },
      {
        '@type': 'BreadcrumbList',
        itemListElement: [
          { '@type': 'ListItem', position: 1, name: 'Beranda', item: `${SITE_URL}/` },
          { '@type': 'ListItem', position: 2, name: 'Kontak', item: `${SITE_URL}/contact` },
        ],
      }
    );
  } else {
    path = '/';
    title = `${ownerName} — Web Developer, IT Support & Data Entry`;
    graph.push(
      {
        '@type': 'WebSite',
        '@id': `${SITE_URL}/#website`,
        url: `${SITE_URL}/`,
        name: ownerName,
        alternateName: [
          profile.brandTitle || 'RISA KURNIAWAN',
          'R. Kurniawan',
          `Portofolio ${ownerName}`,
          'risakurniawan.web.id',
        ],
        description,
        inLanguage: 'id-ID',
        publisher: { '@id': `${SITE_URL}/#person` },
      },
      personEntity,
      {
        '@type': 'ProfilePage',
        '@id': `${SITE_URL}/#profilepage`,
        url: `${SITE_URL}/`,
        name: `${ownerName} — Portofolio & Ruang Kerja Digital Resmi`,
        isPartOf: { '@id': `${SITE_URL}/#website` },
        mainEntity: { '@id': `${SITE_URL}/#person` },
      }
    );
  }

  const canonicalUrl = `${SITE_URL}${path === '/' ? '/' : path}`;
  const jsonLd: Record<string, unknown> = {
    '@context': 'https://schema.org',
    '@graph': graph.length > 0 ? graph : [personEntity],
  };

  const noscriptHtml = `<noscript>
      <main>
        <h1>${escapeHtml(title)}</h1>
        <p>${escapeHtml(description)}</p>
${noscriptExtra ? `        ${noscriptExtra}\n` : ''}${buildNavLinksHtml()}
      </main>
    </noscript>`;

  return {
    statusCode,
    path,
    title,
    description,
    canonicalUrl,
    robots,
    ogType,
    image,
    brandTitle,
    jsonLd,
    noscriptHtml,
  };
}

export function injectSeoIntoHtml(htmlTemplate: string, seo: ServerSeoResult): string {
  const safeTitle = escapeHtml(seo.title);
  const safeDesc = escapeHtml(seo.description);
  const safeRobots = escapeHtml(seo.robots);
  const safeCanonical = escapeHtml(seo.canonicalUrl);
  const safeImage = escapeHtml(seo.image);
  const safeBrand = escapeHtml(seo.brandTitle);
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

    <!-- Open Graph / Facebook / WhatsApp / LinkedIn -->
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

    <!-- Twitter / X Cards -->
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
  output = output.replace(
    /<!--\s*SEO_META_START\s*-->[\s\S]*?<!--\s*SEO_META_END\s*-->/,
    headBlock
  );
  output = output.replace(
    /<!--\s*SEO_JSONLD_START\s*-->[\s\S]*?<!--\s*SEO_JSONLD_END\s*-->/,
    jsonLdBlock
  );
  output = output.replace(
    /<!--\s*SEO_NOSCRIPT_START\s*-->[\s\S]*?<!--\s*SEO_NOSCRIPT_END\s*-->/,
    noscriptBlock
  );
  return output;
}
