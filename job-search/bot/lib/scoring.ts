import type {
  AiRecommendation,
  CvProfile,
  FitBreakdown,
  JobListing,
  MatchDimensionScore,
  ScoringWeights,
  SeniorityLevel,
  WorkArrangement,
} from "./types.js";

const DEFAULT_WEIGHTS: ScoringWeights = {
  overallProfile: 0.3,
  technicalSkills: 0.25,
  experienceSeniority: 0.2,
  careerInterests: 0.15,
  locationArrangement: 0.1,
};

function clamp(n: number, min = 0, max = 100): number {
  return Math.max(min, Math.min(max, n));
}

function normalizeWeights(weights: ScoringWeights): ScoringWeights {
  const sum =
    weights.overallProfile +
    weights.technicalSkills +
    weights.experienceSeniority +
    weights.careerInterests +
    weights.locationArrangement;
  if (sum <= 0) return DEFAULT_WEIGHTS;
  return {
    overallProfile: weights.overallProfile / sum,
    technicalSkills: weights.technicalSkills / sum,
    experienceSeniority: weights.experienceSeniority / sum,
    careerInterests: weights.careerInterests / sum,
    locationArrangement: weights.locationArrangement / sum,
  };
}

function normalizeText(text: string): string {
  return text
    .toLowerCase()
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .replace(/[^a-z0-9+#.\s-]/g, " ");
}

function plainWords(text: string): string {
  return normalizeText(text)
    .replace(/[^a-z0-9+#]+/g, " ")
    .trim();
}

function tokenize(text: string): string[] {
  return normalizeText(text)
    .split(/\s+/)
    .filter((t) => t.length > 1);
}

function includesAny(haystack: string, needles: string[]): string[] {
  // Whole words only: "AI" must not match "maintain".
  const h = ` ${plainWords(haystack)} `;
  const hits: string[] = [];
  for (const needle of needles) {
    const n = plainWords(needle);
    if (n.length < 2) continue;
    if (h.includes(` ${n} `)) hits.push(needle);
  }
  return hits;
}

function unique(items: string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of items) {
    const key = normalizeText(item);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    out.push(item);
  }
  return out;
}

function skillCatalog(profile: CvProfile): string[] {
  return unique([
    ...(profile.skills.dataBi ?? []),
    ...(profile.skills.programming ?? []),
    ...(profile.skills.webTools ?? []),
    ...(profile.skills.aiAutomation ?? []),
    "SQL",
    "Python",
    "Power BI",
    "Metabase",
    "Data Analysis",
    "Business Intelligence",
    "AI Agents",
    "Prompt Engineering",
    "Workflow Automation",
    "Information Systems",
  ]);
}

/** Years of experience the ad asks for, or null when it does not say. */
function requiredYears(description: string): number | null {
  const t = normalizeText(description).replace(/\s+/g, " ");
  const years: number[] = [];
  const patterns = [
    /(\d{1,2})\s?\+?(?:\s?(?:-|a|to|ou|or)\s?\d{1,2})?\s?\+?\s?(?:years|anos)\b.{0,40}?experi/g,
    /experi\w* .{0,40}?(\d{1,2})\s?\+?(?:\s?(?:-|a|to|ou|or)\s?\d{1,2})?\s?\+?\s?(?:years|anos)\b/g,
  ];
  for (const pattern of patterns) {
    for (const m of t.matchAll(pattern)) {
      const n = Number(m[1]);
      // Larger numbers describe the company's history, not the candidate.
      if (n <= 12) years.push(n);
    }
  }
  return years.length ? Math.max(...years) : null;
}

/** The title decides; the description is only used when the title says nothing. */
export function inferSeniority(job: {
  title: string;
  description?: string;
  seniority?: SeniorityLevel;
}): SeniorityLevel {
  const title = plainWords(job.title);
  const seniorTitle =
    /\b(senior|sr|lead|leader|principal|staff|head|director|diretor|diretora|architect|arquiteto|arquiteta|expert|chief|vp|engineering manager)\b/.test(
      title,
    );
  if (/\b(intern|internship|estagio|estagios|estagiario|estagiaria|trainee|traineeship|graduate|graduates|early career)\b/.test(title)) {
    return "internship";
  }
  if (/\b(junior|jr|entry level)\b/.test(title)) return seniorTitle ? "mid" : "junior";
  if (seniorTitle) return "senior";
  if (/\b(mid|mid level|pleno|intermedio|intermediate|manager|coordenador|coordenadora)\b/.test(title)) {
    return "mid";
  }
  if (job.seniority && job.seniority !== "unknown") return job.seniority;

  const description = job.description ?? "";
  const years = requiredYears(description);
  if (years !== null) return years >= 5 ? "senior" : years >= 3 ? "mid" : "junior";
  if (
    /\b(recem licenciad\w+|recem formad\w+|recent graduate|recently graduated|estagio profissional|estagio curricular|entry level|sem experiencia)\b/.test(
      plainWords(description),
    )
  ) {
    return "junior";
  }
  return "unknown";
}

const LANGUAGES: [profileName: string, pattern: string][] = [
  ["French", "french|frances|francesa|francais"],
  ["German", "german|alemao|alema|deutsch"],
  ["Italian", "italian|italiano|italiana"],
  ["Dutch", "dutch|holandes|neerlandes"],
  ["Spanish", "spanish|espanhol|espanhola"],
  ["Swedish", "swedish|sueco"],
  ["Danish", "danish|dinamarques"],
  ["Norwegian", "norwegian|noruegues"],
  ["Finnish", "finnish|finlandes"],
  ["Polish", "polish|polaco"],
  ["Czech", "czech|checo"],
  ["Hebrew", "hebrew|hebraico"],
];

/** Languages the ad clearly requires and the profile does not list. */
function missingLanguages(job: JobListing, profile: CvProfile): string[] {
  const known = (profile.skills.languages ?? []).map((l) => normalizeText(l.name));
  const title = plainWords(job.title);
  const description = plainWords(job.description ?? "");
  return LANGUAGES.filter(([name, pattern]) => {
    if (known.includes(name.toLowerCase()) || known.some((k) => pattern.split("|").includes(k))) {
      return false;
    }
    return (
      new RegExp(`\\b(${pattern})\\b`).test(title) ||
      new RegExp(`\\b(fluent|fluente|fluency|native|nativo|proficient)( in| em)? (${pattern})\\b`).test(description)
    );
  }).map(([name]) => name);
}

const GENERIC_INTEREST_WORDS = new Set([
  "and", "or", "e", "roles", "role", "oriented", "technology", "estagio", "internship",
  "trainee", "graduate", "junior",
]);

/** Career interests named in the title, matched by word stem ("Business Analysis" ~ "Business Analyst"). */
function interestsInTitle(title: string, interests: string[]): string[] {
  const text = ` ${plainWords(title)} `
    .replace(/ (ia|ml|llm|genai|agentic|artificial intelligence|inteligencia artificial|machine learning)(?= )/g, " ai")
    .replace(/ dados(?= )/g, " data");
  const titleStems = new Set(text.trim().split(/\s+/).map((w) => w.slice(0, 5)));
  const hits: string[] = [];
  for (const interest of interests.flatMap((i) => i.split(/&|,|\//))) {
    const terms = (/artificial intelligence/i.test(interest) ? "ai" : plainWords(interest))
      .split(" ")
      .filter((w) => w && !GENERIC_INTEREST_WORDS.has(w));
    if (terms.length && terms.every((w) => titleStems.has(w.slice(0, 5)))) hits.push(interest.trim());
  }
  return unique(hits);
}

function inferArrangement(
  jobText: string,
  explicit?: WorkArrangement,
): WorkArrangement {
  if (explicit && explicit !== "unknown") return explicit;
  const t = normalizeText(jobText);
  if (/hibrid|hybrid/.test(t)) return "hybrid";
  if (/remote|remoto|teletrabalho|fully remote|100% remoto/.test(t)) {
    return "remote";
  }
  if (/presencial|on.?site|onsite|escritorio/.test(t)) return "onsite";
  return "unknown";
}

function extractRequirementBuckets(description: string): {
  mandatory: string[];
  preferred: string[];
} {
  const text = description || "";
  const lower = normalizeText(text);
  const preferredSection =
    /(?:nice to have|preferencial|preferred|desejavel|desejável|plus|bonus|advantageous)([\s\S]{0,800})/i.exec(
      text,
    );
  const mandatorySection =
    /(?:requirements|requisitos|obrigat|must have|mandatory|essential|necessário|necessario)([\s\S]{0,800})/i.exec(
      text,
    );

  const skillLike =
    /\b(?:python|sql|power\s*bi|metabase|javascript|typescript|java|excel|tableau|looker|spark|airflow|aws|azure|gcp|react|node|firebase|git|docker|kubernetes|tableau|power query|etl|dbt|prompt|agents?|automation|workflow|business intelligence|data analysis|analise de dados|análise de dados|machine learning|llm|consulting|product management|business analysis)\b/gi;

  const preferredHits = preferredSection
    ? Array.from(preferredSection[1].matchAll(skillLike)).map((m) => m[0])
    : [];
  const mandatoryHits = mandatorySection
    ? Array.from(mandatorySection[1].matchAll(skillLike)).map((m) => m[0])
    : [];

  const allHits = Array.from(text.matchAll(skillLike)).map((m) => m[0]);
  const preferredSet = new Set(preferredHits.map((h) => normalizeText(h)));

  let mandatory = unique(
    mandatoryHits.length > 0
      ? mandatoryHits
      : allHits.filter((h) => !preferredSet.has(normalizeText(h))),
  );
  let preferred = unique(preferredHits);

  // Soften: if no explicit mandatory section, treat uncommon advanced skills as preferred.
  if (!mandatorySection && /senior|5\+ years|anos de experiencia|anos de experiência/.test(lower)) {
    preferred = unique([...preferred, ...mandatory]);
  }

  return { mandatory, preferred };
}

function scoreRatio(hits: number, total: number, emptyScore = 55): number {
  if (total <= 0) return emptyScore;
  return clamp(Math.round((hits / total) * 100));
}

function dimension(
  id: string,
  label: string,
  weight: number,
  score: number,
  notes: string[],
): MatchDimensionScore {
  const s = clamp(score);
  return {
    id,
    label,
    weight,
    score: s,
    weighted: Math.round(s * weight * 10) / 10,
    notes,
  };
}

export function scoreJobFit(
  job: JobListing,
  profile: CvProfile,
): { score: number; score100: number; breakdown: FitBreakdown } {
  const weights = normalizeWeights(profile.scoringWeights ?? DEFAULT_WEIGHTS);
  const skills = skillCatalog(profile);
  const interests = profile.preferences?.interests ?? [];
  const jobText = [
    job.title,
    job.company,
    job.description ?? "",
    job.rawNotes ?? "",
    ...(job.mandatoryRequirements ?? []),
    ...(job.preferredQualifications ?? []),
  ].join("\n");

  const buckets =
    job.mandatoryRequirements?.length || job.preferredQualifications?.length
      ? {
          mandatory: job.mandatoryRequirements ?? [],
          preferred: job.preferredQualifications ?? [],
        }
      : extractRequirementBuckets(job.description ?? job.rawNotes ?? "");

  const matchingSkills = includesAny(jobText, skills);
  const skillCovers = (req: string): boolean => {
    const n = ` ${plainWords(req)} `;
    return skills.some((skill) => {
      const s = ` ${plainWords(skill)} `;
      return n.includes(s) || s.includes(n) || s.includes(`${n.trimEnd()}s `);
    });
  };
  const missingMand = buckets.mandatory.filter((req) => !skillCovers(req));
  const missingPref = buckets.preferred.filter((req) => !skillCovers(req));

  // --- Technical skills (25%) ---
  // Mandatory gaps hurt; preferred gaps are soft only.
  let techScore = scoreRatio(
    matchingSkills.length,
    Math.max(6, Math.min(skills.length, 12)),
    45,
  );
  if (buckets.mandatory.length > 0) {
    const covered = buckets.mandatory.length - missingMand.length;
    const mandRatio = covered / buckets.mandatory.length;
    techScore = clamp(
      Math.round(mandRatio * 70 + (matchingSkills.length > 0 ? 20 : 0)),
    );
  }
  techScore = clamp(techScore - missingPref.length * 2);
  const techNotes = [
    matchingSkills.length
      ? `Competências alinhadas: ${matchingSkills.slice(0, 8).join(", ")}`
      : "Poucas competências técnicas explícitas em comum.",
    missingMand.length
      ? `Lacunas em requisitos obrigatórios: ${missingMand.slice(0, 5).join(", ")}`
      : "Sem lacunas graves em requisitos obrigatórios identificados.",
    missingPref.length
      ? `Nice-to-have em falta (penalização ligeira): ${missingPref.slice(0, 5).join(", ")}`
      : "Nice-to-have cobertos ou não listados.",
  ];
  // --- Experience & seniority (20%) ---
  const seniority = inferSeniority(job);
  const preferredSeniority = profile.preferences?.seniorityLevels ?? [
    "internship",
    "entry",
    "junior",
  ];
  let seniorityScore = 55;
  const seniorityNotes: string[] = [];
  if (seniority === "internship" || seniority === "entry" || seniority === "junior") {
    seniorityScore = preferredSeniority.includes(seniority) ? 92 : 80;
    seniorityNotes.push(`Nível ${seniority} adequado a estágio/junior/entry-level.`);
  } else if (seniority === "mid") {
    seniorityScore = 48;
    seniorityNotes.push(
      "Vaga de nível intermédio — possível stretch, mas exige mais experiência.",
    );
  } else if (seniority === "senior" || seniority === "lead") {
    seniorityScore = 18;
    seniorityNotes.push(
      "Vaga sénior/lead — desalinhada com perfil de estágio/junior; forte desincentivo.",
    );
  } else {
    seniorityScore = 60;
    seniorityNotes.push("Senioridade não explícita; pontuação neutra.");
  }
  const expHighlights = profile.experience.flatMap((e) => [
    e.title,
    e.company,
    ...(e.highlights ?? []),
  ]);
  const expHits = includesAny(jobText, expHighlights);
  if (expHits.length > 0) {
    seniorityScore = clamp(seniorityScore + Math.min(12, expHits.length * 3));
    seniorityNotes.push(`Experiência relevante referida: ${expHits.slice(0, 4).join("; ")}`);
  }

  // --- Career interests (15%) ---
  const interestHits = includesAny(jobText, [
    ...interests,
    ...(profile.preferences?.targetKeywords ?? []),
  ]);
  const avoidHits = includesAny(jobText, profile.preferences?.avoidKeywords ?? []);
  // A field named in the title says what the job is; in the description it is often filler.
  const titleHits = interestsInTitle(job.title, [
    ...interests,
    ...(profile.preferences?.targetKeywords ?? []),
  ]);
  let interestScore = 55;
  if (interests.length) {
    if (titleHits.length >= 2) interestScore = 98;
    else if (titleHits.length === 1) interestScore = 82;
    else interestScore = Math.min(45, 20 + interestHits.length * 8);
  }
  if (avoidHits.length) interestScore = clamp(interestScore - avoidHits.length * 20);
  const interestNotes = [
    titleHits.length
      ? `Área da vaga coincide com os teus interesses: ${titleHits.join(", ")}`
      : "O título da vaga não é das tuas áreas de interesse.",
    interestHits.length
      ? `Interesses de carreira presentes: ${interestHits.join(", ")}`
      : "Pouca sobreposição explícita com interesses de carreira.",
    avoidHits.length
      ? `Palavras a evitar encontradas: ${avoidHits.join(", ")}`
      : "Sem sinais de exclusão nas preferências.",
  ];

  // --- Location & arrangement (10%) ---
  const locationText = `${job.location ?? ""} ${jobText}`;
  const preferredLocs = profile.preferences?.preferredLocations ?? ["Lisboa", "Lisbon"];
  const locHits = includesAny(locationText, [
    ...preferredLocs,
    "Lisboa",
    "Lisbon",
    "Oeiras",
    "Cascais",
    "Amadora",
    "Sintra",
  ]);
  const arrangement = inferArrangement(jobText, job.workArrangement);
  const preferredArr = profile.preferences?.workArrangements ?? [
    "hybrid",
    "onsite",
    "remote",
  ];
  let locationScore = 50;
  const locationNotes: string[] = [];
  if (locHits.length > 0) {
    locationScore = 88;
    locationNotes.push(`Localização compatível (${locHits.slice(0, 3).join(", ")}).`);
  } else if (/portugal|porto|braga|coimbra|faro|aveiro/.test(normalizeText(locationText))) {
    locationScore = profile.preferences?.openToPortugalElsewhere ? 72 : 45;
    locationNotes.push(
      profile.preferences?.openToPortugalElsewhere
        ? "Em Portugal fora da área de Lisboa — aceite pelas preferências."
        : "Em Portugal, mas fora das localizações preferidas.",
    );
  } else if (!job.location) {
    locationScore = 55;
    locationNotes.push("Localização indisponível — não inventada; pontuação neutra.");
  } else {
    locationScore = 30;
    locationNotes.push(`Localização pouco alinhada: ${job.location}`);
  }
  if (arrangement !== "unknown") {
    if (preferredArr.includes(arrangement)) {
      locationScore = clamp(locationScore + 8);
      locationNotes.push(`Regime ${arrangement} dentro das preferências.`);
    } else {
      locationScore = clamp(locationScore - 12);
      locationNotes.push(`Regime ${arrangement} fora das preferências.`);
    }
  } else {
    locationNotes.push("Regime de trabalho não indicado.");
  }

  // --- Overall profile compatibility (30%) ---
  const educationBits = profile.education.flatMap((e) => [
    e.degree,
    ...(e.areas ?? []),
    e.school,
  ]);
  const eduHits = includesAny(jobText, educationBits);
  const summaryBits = tokenize(
    [
      profile.summary ?? "",
      ...profile.projects ?? [],
      ...expHighlights,
      ...educationBits,
    ].join(" "),
  );
  const jobTokens = new Set(tokenize(jobText));
  let overlap = 0;
  for (const token of summaryBits.slice(0, 80)) {
    if (jobTokens.has(token)) overlap += 1;
  }
  let overallScore = clamp(35 + overlap * 2 + eduHits.length * 6 + interestHits.length * 4);
  if (seniority === "senior" || seniority === "lead") {
    overallScore = clamp(overallScore - 25);
  }
  if (missingMand.length >= 3) overallScore = clamp(overallScore - 15);
  const overallNotes = [
    eduHits.length
      ? `Formação alinhada: ${eduHits.slice(0, 4).join(", ")}`
      : "Formação sem menção directa no anúncio.",
    `Sobreposição semântica aproximada: ${overlap} tokens relevantes.`,
    missingMand.length >= 3
      ? "Vários requisitos obrigatórios em falta reduzem a compatibilidade global."
      : "Compatibilidade global sustentada pelo perfil de Informática de Gestão + AI/dados.",
  ];

  const dimensions: MatchDimensionScore[] = [
    dimension(
      "overallProfile",
      "Compatibilidade global do perfil",
      weights.overallProfile,
      overallScore,
      overallNotes,
    ),
    dimension(
      "technicalSkills",
      "Competências técnicas",
      weights.technicalSkills,
      techScore,
      techNotes,
    ),
    dimension(
      "experienceSeniority",
      "Experiência e senioridade",
      weights.experienceSeniority,
      seniorityScore,
      seniorityNotes,
    ),
    dimension(
      "careerInterests",
      "Interesses de carreira",
      weights.careerInterests,
      interestScore,
      interestNotes,
    ),
    dimension(
      "locationArrangement",
      "Localização e regime",
      weights.locationArrangement,
      locationScore,
      locationNotes,
    ),
  ];

  const missingLangs = missingLanguages(job, profile);
  // Deal-breakers cap the total, so a good skill overlap cannot hide them.
  const caps = [100];
  if (seniority === "senior" || seniority === "lead") caps.push(40);
  if (seniority === "mid") caps.push(62);
  // Ads that never state a level must not outrank real junior roles and internships.
  if (seniority === "unknown") caps.push(70);
  if (interests.length && titleHits.length === 0) caps.push(55);
  if (missingLangs.length) caps.push(40);
  const entryLevelInField =
    titleHits.length > 0 &&
    (seniority === "internship" || seniority === "entry" || seniority === "junior");
  const weighted = dimensions.reduce((acc, d) => acc + d.score * d.weight, 0);
  const score100 = clamp(
    Math.min(...caps, Math.round(weighted + (entryLevelInField ? 8 : 0))),
  );

  const strengths: string[] = [];
  const weaknesses: string[] = [];
  const concerns: string[] = [];

  if (matchingSkills.length) {
    strengths.push(`Já dominas: ${matchingSkills.slice(0, 6).join(", ")}.`);
  }
  if (eduHits.length) {
    strengths.push("A formação em Informática de Gestão é relevante para o papel.");
  }
  if (seniority === "internship" || seniority === "junior" || seniority === "entry") {
    strengths.push("Nível de senioridade alinhado com estágios/junior/entry-level.");
  }
  if (interestHits.length) {
    strengths.push(`Alinha com interesses: ${interestHits.join(", ")}.`);
  }

  if (missingMand.length) {
    weaknesses.push(
      `Requisitos obrigatórios potencialmente em falta: ${missingMand.slice(0, 5).join(", ")}.`,
    );
  }
  if (missingPref.length) {
    weaknesses.push(
      `Qualificações preferenciais em falta (não bloqueantes): ${missingPref.slice(0, 5).join(", ")}.`,
    );
  }
  if (missingLangs.length) {
    concerns.push(`Pede uma língua que não está no teu perfil: ${missingLangs.join(", ")}.`);
  }
  if (seniority === "mid") {
    concerns.push("Pode esperar mais anos de experiência do que o perfil actual.");
  }
  if (seniority === "senior" || seniority === "lead") {
    concerns.push("Perfil junior/estágio face a uma vaga sénior — candidatura pouco recomendada.");
  }
  if (!job.description) {
    concerns.push(
      "Descrição completa indisponível — a análise usa apenas título/metadados; não inventámos requisitos.",
    );
  }
  if (job.active === false) {
    concerns.push("A vaga pode já não estar activa.");
  }

  let recommendation: AiRecommendation = "consider";
  if (score100 >= 72 && seniority !== "senior" && seniority !== "lead" && missingMand.length <= 1) {
    recommendation = "apply";
  } else if (score100 < 45 || seniority === "senior" || seniority === "lead" || missingMand.length >= 3) {
    recommendation = "skip";
  }

  const whyMatches =
    recommendation === "apply"
      ? "O anúncio alinha-se bem com o teu percurso em AI/dados/BI e com o nível de experiência actual."
      : recommendation === "skip"
        ? "Há desalinhamentos relevantes de senioridade, requisitos ou interesses que tornam esta vaga pouco adequada."
        : "Há pontos de contacto com o teu perfil, mas também lacunas ou incertezas — vale a pena avaliar com cuidado.";

  const notes = [
    `Score total: ${score100}/100 (recomendação: ${recommendation})`,
    ...dimensions.map((d) => `${d.label}: ${d.score}/100 (peso ${(d.weight * 100).toFixed(0)}%)`),
    ...strengths.map((s) => `+ ${s}`),
    ...weaknesses.map((w) => `- ${w}`),
  ];

  // Legacy 0–10 average for older consumers
  const score10 = clamp(Math.round(score100 / 10), 0, 10);

  return {
    score: score10,
    score100,
    breakdown: {
      experienceMatch: clamp(Math.round(techScore / 10), 0, 10),
      ageFit: null,
      applicantCompetition:
        job.applicantCount == null
          ? null
          : clamp(
              Math.round(
                (job.applicantCount <= 20
                  ? 90
                  : job.applicantCount <= 50
                    ? 70
                    : job.applicantCount <= 100
                      ? 50
                      : 30) / 10,
              ),
              0,
              10,
            ),
      notes,
      score100,
      dimensions,
      strengths,
      weaknesses,
      missingMandatory: missingMand,
      missingPreferred: missingPref,
      matchingSkills,
      concerns,
      recommendation,
      whyMatches,
    },
  };
}
