import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { matchesLocation, matchesQuery } from "../bot/lib/fetch-jobs.js";
import { inferSeniority, scoreJobFit } from "../bot/lib/scoring.js";
import type { CvProfile, JobListing } from "../bot/lib/types.js";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const profile = JSON.parse(
  await readFile(path.join(root, "data/cv-profile.json"), "utf8"),
) as CvProfile;

const juniorAi: JobListing = {
  id: "test_junior_ai",
  title: "Estágio AI / Data Analyst",
  company: "Example Labs",
  location: "Lisboa",
  source: "indeed_pt",
  url: "https://example.com/jobs/ai-intern",
  description: `
Requisitos: Python, SQL, interesse em AI agents e business intelligence.
Preferencial: Power BI, Metabase, prompt engineering.
Regime híbrido em Lisboa. Estágio curricular ou profissional.
`,
  workArrangement: "hybrid",
  employmentType: "internship",
  seniority: "internship",
  mandatoryRequirements: ["Python", "SQL"],
  preferredQualifications: ["Power BI", "Metabase"],
};

const seniorEng: JobListing = {
  id: "test_senior",
  title: "Senior Software Engineer",
  company: "BigCo",
  location: "Porto",
  source: "linkedin_jobs",
  url: "https://example.com/jobs/senior",
  description: "5+ years experience. Lead team. Java, Kubernetes, director track.",
  seniority: "senior",
  employmentType: "full_time",
  mandatoryRequirements: ["Java", "Kubernetes", "5+ years"],
};

const a = scoreJobFit(juniorAi, profile);
const b = scoreJobFit(seniorEng, profile);

console.log(
  JSON.stringify(
    {
      juniorAi: {
        score100: a.score100,
        recommendation: a.breakdown.recommendation,
        strengths: a.breakdown.strengths,
      },
      seniorEng: {
        score100: b.score100,
        recommendation: b.breakdown.recommendation,
      },
    },
    null,
    2,
  ),
);

if (a.score100 < 60) {
  throw new Error(`Expected junior AI role to score reasonably high, got ${a.score100}`);
}
if (a.breakdown.recommendation === "skip") {
  throw new Error("Junior AI internship should not be skip");
}
if (b.score100 >= a.score100) {
  throw new Error("Senior role should score below junior AI fit");
}
if (b.breakdown.recommendation !== "skip") {
  throw new Error("Senior role should recommend skip");
}

const seniorityCases: [string, string, string][] = [
  ["Extracurricular Internship: AI Developer", "", "internship"],
  ["Junior Data Analyst", "You will work with senior staff and lead topics.", "junior"],
  ["Head of Data", "", "senior"],
  ["Data Analyst", "At least 5 years of experience in SQL.", "senior"],
  ["Data Analyst", "Experiência de 3 anos em Power BI.", "mid"],
  ["Data Analyst", "Work with leading companies and our senior staff.", "unknown"],
];
for (const [title, description, expected] of seniorityCases) {
  const got = inferSeniority({ title, description });
  if (got !== expected) throw new Error(`Seniority of "${title}": expected ${expected}, got ${got}`);
}

const french = scoreJobFit({ ...juniorAi, title: "Junior Data Analyst - French speaker" }, profile);
if (french.score100 > 40) throw new Error("A required language missing from the profile should cap the score");

if (matchesQuery("Retail Manager", "AI")) throw new Error("AI must not match inside other words");
if (!matchesQuery("Data Analyst", "analista de dados")) throw new Error("PT query should match EN title");
if (!matchesLocation("Oeiras, Portugal", false, "Lisboa")) throw new Error("Oeiras is Greater Lisbon");
if (matchesLocation("USA", true, "Lisboa")) throw new Error("US-only remote jobs are not useful");

console.log("scoring ok");
