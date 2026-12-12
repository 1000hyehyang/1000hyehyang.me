import "server-only";

import path from "node:path";
import { cache } from "react";
import { readPortfolio } from "./portfolio-documents";

let builtPortfolio: ReturnType<typeof readPortfolio> | undefined;

// Static content is immutable for a production build. Keep edits visible in dev.
const getPortfolio = cache(() => {
  if (builtPortfolio) return builtPortfolio;
  const portfolio = readPortfolio(path.join(process.cwd(), "src/content/portfolio"));
  if (process.env.NODE_ENV === "production") builtPortfolio = portfolio;
  return portfolio;
});

export function getAllPortfolio() {
  return getPortfolio().projects;
}

export function getPortfolioBySlug(category: string, slug: string) {
  const document = getPortfolio().documents.get(slug);
  return document?.frontmatter.category === category ? document : null;
}
