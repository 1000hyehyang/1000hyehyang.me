import "server-only";

import fs from "node:fs";
import path from "node:path";
import matter from "gray-matter";
import { IMAGE_HOST } from "./config";
import type {
  PortfolioDiscipline,
  PortfolioFrontmatter,
  PortfolioRole,
  PortfolioRouteCategory,
  ResumeHighlightGroup,
  ResumeProjectDetails,
} from "@/types";
import { getPortfolioStartTime, sortPortfolioNewestFirst } from "@/lib/portfolio";

const ROUTE_CATEGORIES = new Set<PortfolioRouteCategory>([
  "project",
  "hackathon",
]);
const DISCIPLINES = new Set<PortfolioDiscipline>(["dev", "design"]);
const SAFE_SLUG_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/i;

type PortfolioDocument = {
  frontmatter: PortfolioFrontmatter;
  content: string;
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isPortfolioRouteCategory(
  value: string,
): value is PortfolioRouteCategory {
  return ROUTE_CATEGORIES.has(value as PortfolioRouteCategory);
}

function optionalString(value: unknown): string | undefined {
  return typeof value === "string" && value.trim().length > 0 ? value : undefined;
}

function optionalStringArray(value: unknown): string[] | undefined {
  return Array.isArray(value) && value.every((item) => typeof item === "string" && item.trim().length > 0)
    ? value
    : undefined;
}

function optionalResumeHighlights(
  value: unknown,
): Array<string | ResumeHighlightGroup> | undefined {
  if (!Array.isArray(value)) return undefined;

  const highlights = value.map((highlight) => {
    if (typeof highlight === "string" && highlight.trim().length > 0) {
      return highlight;
    }

    if (!isRecord(highlight)) return undefined;

    const title = optionalString(highlight.title);
    const items = optionalStringArray(highlight.items);
    return title && items?.length ? { title, items } : undefined;
  });

  return highlights.every(
    (highlight): highlight is string | ResumeHighlightGroup =>
      highlight !== undefined,
  )
    ? highlights
    : undefined;
}

function optionalPortfolioRole(value: unknown): PortfolioRole | undefined {
  if (typeof value === "string" && value.trim().length > 0) {
    return { title: value, contributions: [] };
  }

  if (!isRecord(value)) return undefined;

  const title = optionalString(value.title);
  if (!title) return undefined;

  const hasNoContributions =
    value.contributions === undefined || value.contributions === "";
  const contributions = hasNoContributions
    ? []
    : optionalStringArray(value.contributions);
  if (!contributions || (value.summary != null && typeof value.summary !== "string")) return undefined;

  return {
    title,
    summary: optionalString(value.summary),
    contributions,
  };
}

function optionalResumeProjectDetails(
  value: unknown,
): ResumeProjectDetails | undefined {
  if (!isRecord(value)) return undefined;

  const context = optionalString(value.context);
  const title = optionalString(value.title);
  const logo = optionalString(value.logo);
  const tech = optionalStringArray(value.tech);
  const team = optionalString(value.team);
  const service = optionalString(value.service);
  const infrastructureCriteria = optionalString(value.infrastructureCriteria);
  const highlights = optionalResumeHighlights(value.highlights);

  if (
    !context ||
    !title ||
    !logo ||
    !isImagePath(logo) ||
    !tech?.length ||
    !team ||
    !service ||
    (value.infrastructureCriteria != null && typeof value.infrastructureCriteria !== "string") ||
    !highlights?.length
  ) {
    return undefined;
  }

  return {
    context,
    title,
    logo,
    tech,
    team,
    service,
    infrastructureCriteria,
    highlights,
  };
}

function isHttpsUrl(value: string, hostname?: string): boolean {
  if (!/^https:\/\/[^/]/i.test(value) || /[\s\\]/.test(value)) return false;
  const url = URL.parse(value);
  return !!url && !url.username && !url.password &&
    (!hostname || (url.hostname === hostname && !url.port));
}

function isImagePath(value: string): boolean {
  if (value.startsWith("/")) {
    return /^\/(?!\/)/.test(value) && !/[\s\\]/.test(value);
  }
  return isHttpsUrl(value, IMAGE_HOST);
}

function isPeriod(value: string): boolean {
  const dates = value.split(" - ");
  if (dates.length > 2 || dates.some((date) => !/^\d{4}\.\d{2}\.\d{2}$/.test(date))) return false;
  const [start, end = start] = dates.map(getPortfolioStartTime);
  return start > 0 && end >= start;
}

function parseFrontmatter(
  data: unknown,
  category: PortfolioRouteCategory,
  file: string,
): PortfolioFrontmatter {
  function invalid(field: string): never {
    throw new Error(`포트폴리오 필드 오류: ${file} (${field})`);
  }
  if (!isRecord(data)) invalid("frontmatter");
  const title = optionalString(data.title) ?? invalid("title");
  const period = optionalString(data.period);
  if (!period || !isPeriod(period)) invalid("period");
  const slug = optionalString(data.slug);
  if (!slug || !SAFE_SLUG_PATTERN.test(slug)) invalid("slug");
  const tech = optionalStringArray(data.tech) ?? invalid("tech");
  if (data.category !== undefined && data.category !== category) invalid("category");

  const discipline = data.discipline as PortfolioDiscipline | undefined;
  if (discipline !== undefined && !DISCIPLINES.has(discipline)) invalid("discipline");
  for (const key of ["pinned", "categorizedTech"]) {
    if (data[key] !== undefined && typeof data[key] !== "boolean") invalid(key);
  }
  for (const key of ["githubUrl", "siteUrl", "summary", "teamMembers"]) {
    if (data[key] != null && typeof data[key] !== "string") invalid(key);
  }
  const githubUrl = optionalString(data.githubUrl);
  const siteUrl = optionalString(data.siteUrl);
  if (githubUrl && !isHttpsUrl(githubUrl)) invalid("githubUrl");
  if (siteUrl && !isHttpsUrl(siteUrl)) invalid("siteUrl");
  const images = optionalStringArray(data.images);
  if (data.images != null && data.images !== "" && (!images || !images.every(isImagePath))) {
    invalid("images");
  }
  const myRole = optionalPortfolioRole(data.myRole);
  if (data.myRole != null && data.myRole !== "" && !myRole) invalid("myRole");
  const resume = optionalResumeProjectDetails(data.resume);
  if (data.resume != null && !resume) invalid("resume");

  return {
    title, period, slug, tech, category, discipline, images, githubUrl, siteUrl,
    summary: optionalString(data.summary),
    pinned: data.pinned === true,
    categorizedTech: data.categorizedTech === true,
    teamMembers: optionalString(data.teamMembers),
    myRole, resume,
  };
}

function readMdxFilesRecursively(directoryPath: string): string[] {
  return fs.readdirSync(directoryPath, { withFileTypes: true }).flatMap((item) => {
    const fullPath = path.join(directoryPath, item.name);
    if (item.isDirectory()) return readMdxFilesRecursively(fullPath);
    return item.isFile() && item.name.endsWith(".mdx") ? [fullPath] : [];
  });
}

export function readPortfolio(directory: string) {
  const documents = new Map<string, PortfolioDocument>();
  for (const filePath of readMdxFilesRecursively(directory)) {
    const file = path.relative(directory, filePath);
    const [category] = file.split(path.sep);
    if (!isPortfolioRouteCategory(category)) continue;

    const source = fs.readFileSync(filePath, "utf8");
    // Only accept plain YAML frontmatter, never a file-selected language engine.
    if (!/^---\r?\n/.test(source)) throw new Error(`포트폴리오 헤더 오류: ${file}`);
    let parsed;
    try {
      parsed = matter(source);
    } catch {
      throw new Error(`포트폴리오 YAML 오류: ${file}`);
    }
    const frontmatter = parseFrontmatter(parsed.data, category, file);
    if (documents.has(frontmatter.slug)) {
      throw new Error(`포트폴리오 중복 필드: ${file} (slug)`);
    }
    documents.set(frontmatter.slug, { frontmatter, content: parsed.content });
  }

  const projects = sortPortfolioNewestFirst(
    Array.from(documents.values(), (document) => document.frontmatter),
  );
  return { projects, documents };
}
