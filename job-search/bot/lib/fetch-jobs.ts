import { createHash } from "node:crypto";
import type { JobListing, WorkArrangement } from "./types.js";

export type ExternalJobHit = JobListing & { provider: string };

function stableId(parts: string[]): string {
  return `job_${createHash("sha256").update(parts.join("|")).digest("hex").slice(0, 12)}`;
}

const REQUEST_TIMEOUT_MS = 15_000;

const STOPWORDS = new Set(["or", "and", "de", "da", "do", "em", "para", "the", "in"]);

/** Level words describe seniority, not the field; they never decide a match when a topic is given. */
const LEVEL_WORDS = new Set([
  "estagio",
  "estagios",
  "estagiario",
  "estagiaria",
  "intern",
  "internship",
  "trainee",
  "graduate",
  "junior",
  "jr",
]);

/** Feeds are mostly in English, so Portuguese terms need their English counterpart. */
const SYNONYMS: Record<string, string[]> = {
  estagio: ["intern", "internship", "trainee"],
  estagios: ["intern", "internship", "trainee"],
  estagiario: ["intern", "internship", "trainee"],
  estagiaria: ["intern", "internship", "trainee"],
  dados: ["data"],
  analista: ["analyst"],
  analyst: ["analista"],
  ia: ["ai"],
  ai: ["ml", "llm"],
  programador: ["developer"],
  programadora: ["developer"],
  engenheiro: ["engineer"],
  engenheira: ["engineer"],
  consultor: ["consultant"],
  consultora: ["consultant"],
  gestor: ["manager"],
  gestora: ["manager"],
  produto: ["product"],
  negocio: ["business"],
  automacao: ["automation"],
};

function words(text: string): string[] {
  return text
    .toLowerCase()
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .split(/[^a-z0-9+#]+/)
    .filter((t) => t.length > 1);
}

/** Words that decide a match: the topic words, or the level words when there is no topic. */
function queryTerms(query: string): string[] {
  const tokens = words(query).filter((t) => !STOPWORDS.has(t));
  const topics = tokens.filter((t) => !LEVEL_WORDS.has(t));
  return topics.length > 0 ? topics : tokens;
}

export function matchesQuery(text: string, query: string): boolean {
  const terms = queryTerms(query);
  if (terms.length === 0) return true;
  // Whole words only: "ai" must not match "retail".
  const hay = new Set(words(text));
  return terms.some((t) => [t, ...(SYNONYMS[t] ?? [])].some((w) => hay.has(w)));
}

export function matchesLocation(
  jobLocation: string,
  isRemote: boolean,
  wanted: string,
): boolean {
  const hay = words(jobLocation).join(" ");
  const loc = words(wanted).join(" ");
  // A remote job only helps if it accepts people living in Portugal.
  const remoteOk =
    isRemote &&
    (hay === "" || /\b(remote|worldwide|anywhere|europe|european|emea|eu|portugal)\b/.test(hay));
  if (loc === "remote" || loc === "remoto") return remoteOk;
  if (remoteOk) return true;
  if (!loc || loc === "portugal") return /\b(portugal|lisboa|lisbon|porto|braga)\b/.test(hay);
  if (/\b(lisboa|lisbon)\b/.test(loc)) return /\b(lisboa|lisbon)\b/.test(hay);
  return hay.includes(loc);
}

async function getJson<T>(url: URL | string): Promise<T> {
  const res = await fetch(url, {
    headers: { Accept: "application/json", "User-Agent": "AI-Job-Search/1.0" },
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return (await res.json()) as T;
}

function stripHtml(html: string): string {
  return html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
}

async function fetchRemotive(query: string, location: string): Promise<ExternalJobHit[]> {
  const url = new URL("https://remotive.com/api/remote-jobs");
  url.searchParams.set("search", query);
  url.searchParams.set("limit", "40");
  const data = await getJson<{
    jobs?: {
      id: number;
      url: string;
      title: string;
      company_name: string;
      candidate_required_location?: string;
      job_type?: string;
      category?: string;
      description?: string;
      publication_date?: string;
      salary?: string;
    }[];
  }>(url);
  const out: ExternalJobHit[] = [];
  for (const job of data.jobs ?? []) {
    const blob = `${job.title} ${job.company_name} ${job.candidate_required_location ?? ""} ${job.category ?? ""}`;
    if (!matchesQuery(blob, query)) continue;
    if (!matchesLocation(job.candidate_required_location ?? "", true, location)) continue;
    const id = stableId(["remotive", String(job.id), job.url]);
    out.push({
      id,
      provider: "remotive",
      title: job.title,
      company: job.company_name,
      location: job.candidate_required_location || "Remote",
      source: "Remotive",
      url: job.url,
      description: job.description ? stripHtml(job.description).slice(0, 4000) : undefined,
      salary: job.salary || null,
      postedAt: job.publication_date || null,
      workArrangement: "remote",
      employmentType: job.job_type?.toLowerCase().includes("part")
        ? "part_time"
        : "full_time",
      seniority: "unknown",
      category: job.category || null,
      active: true,
      urlVerified: true,
    });
  }
  return out;
}

async function fetchArbeitnow(query: string, location: string): Promise<ExternalJobHit[]> {
  const data = await getJson<{
    data?: {
      slug: string;
      url: string;
      title: string;
      company_name: string;
      location?: string;
      remote?: boolean;
      description?: string;
      created_at?: number;
      tags?: string[];
      job_types?: string[];
    }[];
  }>("https://www.arbeitnow.com/api/job-board-api");
  const out: ExternalJobHit[] = [];
  for (const job of data.data ?? []) {
    const blob = `${job.title} ${job.company_name} ${job.location ?? ""} ${(job.tags || []).join(" ")}`;
    if (!matchesQuery(blob, query)) continue;
    if (!matchesLocation(job.location ?? "", Boolean(job.remote), location)) continue;
    const arrangement: WorkArrangement = job.remote ? "remote" : "onsite";
    const id = stableId(["arbeitnow", job.slug, job.url]);
    out.push({
      id,
      provider: "arbeitnow",
      title: job.title,
      company: job.company_name,
      location: job.location || (job.remote ? "Remote" : "Europe"),
      source: "Arbeitnow",
      url: job.url,
      description: job.description ? stripHtml(job.description).slice(0, 4000) : undefined,
      postedAt: job.created_at ? new Date(job.created_at * 1000).toISOString() : null,
      workArrangement: arrangement,
      employmentType: "full_time",
      seniority: "unknown",
      category: (job.tags || [])[0] || null,
      active: true,
      urlVerified: true,
    });
  }
  return out.slice(0, 40);
}

/** Jobicy takes one English tag, so send the first topic word translated. */
function jobicyTag(query: string): string {
  const term = queryTerms(query)[0];
  if (!term) return "developer";
  return term === "ai" || term === "analyst" ? term : (SYNONYMS[term]?.[0] ?? term);
}

async function fetchJobicy(query: string, location: string): Promise<ExternalJobHit[]> {
  const url = new URL("https://jobicy.com/api/v2/remote-jobs");
  url.searchParams.set("count", "30");
  url.searchParams.set("tag", jobicyTag(query));
  const data = await getJson<{
    jobs?: {
      id: number;
      url: string;
      jobTitle: string;
      companyName: string;
      jobGeo?: string;
      jobType?: string;
      jobLevel?: string;
      jobDescription?: string;
      pubDate?: string;
      annualSalaryMin?: number;
      annualSalaryMax?: number;
      salaryCurrency?: string;
    }[];
  }>(url);
  const out: ExternalJobHit[] = [];
  for (const job of data.jobs ?? []) {
    const blob = `${job.jobTitle} ${job.companyName} ${job.jobGeo ?? ""} ${job.jobLevel ?? ""}`;
    if (!matchesQuery(blob, query)) continue;
    if (!matchesLocation(job.jobGeo ?? "", true, location)) continue;
    const salary =
      job.annualSalaryMin || job.annualSalaryMax
        ? `${job.annualSalaryMin ?? "?"}–${job.annualSalaryMax ?? "?"} ${job.salaryCurrency || ""}`.trim()
        : null;
    const id = stableId(["jobicy", String(job.id), job.url]);
    out.push({
      id,
      provider: "jobicy",
      title: job.jobTitle,
      company: job.companyName,
      location: job.jobGeo || "Remote",
      source: "Jobicy",
      url: job.url,
      description: job.jobDescription
        ? stripHtml(job.jobDescription).slice(0, 4000)
        : undefined,
      salary,
      postedAt: job.pubDate || null,
      workArrangement: "remote",
      employmentType: "full_time",
      seniority: "unknown",
      category: null,
      active: true,
      urlVerified: true,
    });
  }
  return out;
}

function titleCase(slug: string): string {
  return slug
    .split("-")
    .filter(Boolean)
    .map((w) => w[0].toUpperCase() + w.slice(1))
    .join(" ");
}

/** Landing.jobs: Portuguese tech job board, the main source of roles based in Portugal. */
async function fetchLandingJobs(query: string, location: string): Promise<ExternalJobHit[]> {
  type LandingJob = {
    id: number;
    url: string;
    title: string;
    type?: string;
    remote?: boolean;
    tags?: string[];
    role_description?: string;
    main_requirements?: string;
    nice_to_have?: string;
    published_at?: string;
    expires_at?: string;
    gross_salary_low?: number | null;
    gross_salary_high?: number | null;
    currency_code?: string;
    locations?: { city?: string; country_code?: string }[];
  };
  const pageSize = 50;
  const all: LandingJob[] = [];
  for (let page = 0; page < 4; page += 1) {
    const url = new URL("https://landing.jobs/api/v1/jobs");
    url.searchParams.set("limit", String(pageSize));
    url.searchParams.set("offset", String(page * pageSize));
    const batch = await getJson<LandingJob[]>(url);
    all.push(...batch);
    if (batch.length < pageSize) break;
  }

  const out: ExternalJobHit[] = [];
  for (const job of all) {
    if (!matchesQuery(`${job.title} ${(job.tags ?? []).join(" ")}`, query)) continue;
    const places = (job.locations ?? []).map((l) =>
      l.country_code === "PT" ? l.city || "Portugal" : [l.city, l.country_code].filter(Boolean).join(", "),
    );
    const inPortugal = (job.locations ?? []).some((l) => l.country_code === "PT");
    const jobLocation = [
      ...places.filter((p) => p !== "Portugal"),
      ...(inPortugal ? ["Portugal"] : []),
    ].join(", ");
    if (!matchesLocation(jobLocation, Boolean(job.remote), location)) continue;
    const salary =
      job.gross_salary_low || job.gross_salary_high
        ? `${job.gross_salary_low ?? "?"}–${job.gross_salary_high ?? "?"} ${job.currency_code ?? ""}`.trim()
        : null;
    const description = [
      job.role_description,
      job.main_requirements && `Requirements: ${job.main_requirements}`,
      job.nice_to_have && `Nice to have: ${job.nice_to_have}`,
    ]
      .filter(Boolean)
      .join(" ");
    out.push({
      id: stableId(["landingjobs", String(job.id), job.url]),
      provider: "landing.jobs",
      title: job.title,
      // The feed has no company name; it is the slug in /at/<company>/<job>.
      company: titleCase(/\/at\/([^/]+)\//.exec(job.url)?.[1] ?? "") || "Landing.jobs",
      location: jobLocation || "Remote",
      source: "Landing.jobs",
      url: job.url,
      description: description ? stripHtml(description).slice(0, 4000) : undefined,
      salary,
      postedAt: job.published_at || null,
      deadline: job.expires_at || null,
      workArrangement: job.remote ? "remote" : "unknown",
      employmentType: job.type === "Full-time" ? "full_time" : "unknown",
      seniority: "unknown",
      category: (job.tags ?? [])[0] || null,
      active: true,
      urlVerified: true,
    });
  }
  return out;
}

/** Live job search from public feeds (no API key). Attribution via source + job URL. */
export async function fetchExternalJobs(
  query: string,
  location: string,
): Promise<{ jobs: ExternalJobHit[]; providers: string[]; errors: string[] }> {
  const errors: string[] = [];
  const providers: string[] = [];
  const settled = await Promise.allSettled([
    fetchLandingJobs(query, location),
    fetchRemotive(query, location),
    fetchArbeitnow(query, location),
    fetchJobicy(query, location),
  ]);
  const jobs: ExternalJobHit[] = [];
  const names = ["landing.jobs", "remotive", "arbeitnow", "jobicy"];
  settled.forEach((result, i) => {
    if (result.status === "fulfilled") {
      providers.push(names[i]);
      jobs.push(...result.value);
    } else {
      errors.push(`${names[i]}: ${result.reason instanceof Error ? result.reason.message : "failed"}`);
    }
  });

  const seen = new Set<string>();
  const deduped: ExternalJobHit[] = [];
  for (const job of jobs) {
    const key = `${job.company}|${job.title}`.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    deduped.push(job);
  }
  return { jobs: deduped.slice(0, 50), providers, errors };
}
