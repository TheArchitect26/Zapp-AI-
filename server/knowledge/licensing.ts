import type {
  KnowledgeLicenceClass,
  KnowledgeReusePolicy,
  KnowledgeSourceType,
} from '../../shared/knowledge.ts';

export interface LicenceAssessment {
  licenceClass: KnowledgeLicenceClass;
  licenceId: string;
  reusePolicy: KnowledgeReusePolicy;
  attributionRequired: boolean;
  attributionText: string;
  redistributionAllowed: boolean;
  note: string;
}

const OPEN_SOURCE_LICENCES = new Set([
  'mit',
  'apache-2.0',
  'bsd-2-clause',
  'bsd-3-clause',
  'isc',
  'mpl-2.0',
  'lgpl-2.1',
  'lgpl-3.0',
  'gpl-2.0',
  'gpl-3.0',
  'agpl-3.0',
  'unlicense',
  'zlib',
  'boost-1.0',
  'bsl-1.0',
  'epl-2.0',
]);

export function classifyLicenceAndReuse(params: {
  rawLicenceId?: string | null;
  defaultLicenceClass?: KnowledgeLicenceClass;
  defaultLicenceId?: string;
  authorOrPublisher?: string;
  originalUrl: string;
  sourceType: KnowledgeSourceType;
}): LicenceAssessment {
  const raw = String(params.rawLicenceId || params.defaultLicenceId || '')
    .trim()
    .toLowerCase();
  const publisher = String(params.authorOrPublisher || '').trim() || 'Original publisher';
  const url = String(params.originalUrl || '').trim();

  let licenceClass: KnowledgeLicenceClass = params.defaultLicenceClass || 'unknown';
  let licenceId = params.rawLicenceId?.trim() || params.defaultLicenceId || 'unspecified';
  let reusePolicy: KnowledgeReusePolicy = 'metadata_and_excerpt';
  let redistributionAllowed = false;
  let note = 'Preserve attribution and verify reuse terms before redistributing.';

  if (
    raw === 'cc0' ||
    raw === 'cc0-1.0' ||
    raw === 'public-domain' ||
    raw === 'public domain' ||
    raw === 'us-gov-work' ||
    raw === 'pd'
  ) {
    licenceClass = 'public_domain';
    licenceId = raw || 'CC0-1.0';
    reusePolicy = 'full_index';
    redistributionAllowed = true;
    note = 'Public domain or government work; attribution preserved for provenance.';
  } else if (raw.startsWith('cc-by') || raw.includes('creativecommons.org/licenses/by')) {
    licenceClass = 'creative_commons';
    licenceId = raw.toUpperCase();
    reusePolicy = raw.includes('-nd') ? 'metadata_and_excerpt' : 'full_index';
    redistributionAllowed = !raw.includes('-nc') && !raw.includes('-nd');
    note = raw.includes('-nd')
      ? 'Creative Commons No-Derivatives: keep excerpt and attribution intact.'
      : raw.includes('-nc')
      ? 'Creative Commons Non-Commercial: do not redistribute commercially.'
      : 'Creative Commons Attribution: attribution required for reuse.';
  } else if (OPEN_SOURCE_LICENCES.has(raw)) {
    licenceClass = 'open_source';
    licenceId = raw.toUpperCase();
    reusePolicy = 'full_index';
    redistributionAllowed = true;
    note = `Open-source licence (${licenceId}); follow notice/copyleft obligations.`;
  } else if (
    raw.includes('arxiv') ||
    raw === 'open-access' ||
    raw === 'oa' ||
    raw === 'cc-by-4.0' ||
    raw === 'crossref-tdm'
  ) {
    licenceClass = 'open_access';
    licenceId = params.rawLicenceId?.trim() || 'open-access';
    reusePolicy = 'metadata_and_excerpt';
    redistributionAllowed = false;
    note = 'Open-access scholarly record: index metadata/abstract with citation; check per-article licence before republishing full text.';
  } else if (
    raw.includes('all-rights-reserved') ||
    raw.includes('proprietary') ||
    raw.includes('copyright-restricted') ||
    raw.includes('paywalled')
  ) {
    licenceClass = 'restricted_copyright';
    licenceId = params.rawLicenceId?.trim() || 'all-rights-reserved';
    reusePolicy = 'link_and_cite_only';
    redistributionAllowed = false;
    note = 'Restricted/copyrighted material: store title, metadata, and link citation only.';
  } else if (
    raw.includes('api-terms') ||
    raw.includes('nvd-api') ||
    raw.includes('github-api') ||
    raw.includes('semantic-scholar-api') ||
    raw.includes('stack-exchange')
  ) {
    licenceClass = raw.includes('stack-exchange') ? 'creative_commons' : 'api_terms_restricted';
    licenceId = params.rawLicenceId?.trim() || raw;
    reusePolicy = 'metadata_and_excerpt';
    redistributionAllowed = raw.includes('stack-exchange');
    note = raw.includes('stack-exchange')
      ? 'Stack Exchange content requires CC BY-SA 4.0 attribution and original link.'
      : 'Public API governed by provider terms of service and rate limits; keep concise excerpts and links.';
  } else if (params.sourceType === 'official_docs' || licenceClass === 'commercial_docs') {
    licenceClass = 'commercial_docs';
    licenceId = params.rawLicenceId?.trim() || 'official-docs-terms';
    reusePolicy = 'metadata_and_excerpt';
    redistributionAllowed = false;
    note = 'Official vendor documentation: store concise summary, version metadata, and canonical URL.';
  } else if (licenceClass === 'unknown') {
    reusePolicy = 'link_and_cite_only';
    note = 'Unspecified licence: default to safe link-and-cite-only indexing.';
  }

  // Never allow unverified restricted sources to be full-indexed
  if (licenceClass === 'restricted_copyright' && reusePolicy === 'full_index') {
    reusePolicy = 'link_and_cite_only';
  }

  const attributionText = `${publisher} (${licenceId}) — ${url}`;
  return {
    licenceClass,
    licenceId,
    reusePolicy,
    attributionRequired: licenceClass !== 'public_domain',
    attributionText,
    redistributionAllowed,
    note,
  };
}

export function enforceContentByReusePolicy(
  policy: KnowledgeReusePolicy,
  summary: string,
  excerpt: string
): { summary: string; excerpt: string; allowed: boolean } {
  if (policy === 'block') {
    return { summary: '', excerpt: '', allowed: false };
  }
  if (policy === 'link_and_cite_only') {
    return {
      summary: summary.slice(0, 220),
      excerpt: '',
      allowed: true,
    };
  }
  if (policy === 'metadata_and_excerpt') {
    return {
      summary: summary.slice(0, 500),
      excerpt: excerpt.slice(0, 320),
      allowed: true,
    };
  }
  return {
    summary: summary.slice(0, 1200),
    excerpt: excerpt.slice(0, 1200),
    allowed: true,
  };
}
