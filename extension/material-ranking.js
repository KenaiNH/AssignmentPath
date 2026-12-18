const canvasRankingVersion = "canvas-content-3";
const minimumCanvasRelevance = 0.25;
const moduleProximity = { direct: 1, "same-module": 1, neighbor: 0.35, filename: 0.35 };
const rankingStopWords = new Set([
  "about", "after", "also", "and", "answer", "answers", "are", "before", "can", "docx", "each", "from", "have", "how",
  "include", "included", "includes", "instructions", "into", "key", "keys", "may", "more", "multiple", "must", "not", "notes", "one",
  "only", "out", "pdf", "please", "pptx", "should", "solution", "solutions",
  "than", "that", "their", "then", "there", "these",
  "they", "this", "through", "use", "used", "was", "were", "what", "when", "where", "which", "who", "will",
  "with", "would", "you", "your",
]);

function relevanceWords(text) {
  return titleWords(text).filter((word) => word.length >= 3 && word.length <= 40 && /\p{L}/u.test(word)
    && !rankingStopWords.has(word) && !genericTitleWords.has(word));
}

function wordCounts(words) {
  const counts = new Map();
  for (const word of words) counts.set(word, (counts.get(word) ?? 0) + 1);
  return counts;
}

function tfIdfVector(counts, inverseFrequency) {
  const weights = new Map();
  let sumSquares = 0;
  for (const [term, count] of counts) {
    const weight = (1 + Math.log(count)) * inverseFrequency(term);
    weights.set(term, weight);
    sumSquares += weight ** 2;
  }
  return { weights, length: Math.sqrt(sumSquares) };
}

function cosineSimilarity(query, document) {
  if (!query.length || !document.length) return 0;
  let dot = 0;
  for (const [word, weight] of query.weights) dot += weight * (document.weights.get(word) ?? 0);
  return Math.min(1, dot / (query.length * document.length));
}

function dateProximity(first, second) {
  const difference = Math.abs(Date.parse(first) - Date.parse(second));
  return Number.isFinite(difference) ? Math.max(0, 1 - difference / (30 * 24 * 60 * 60 * 1000)) : 0;
}

function numberedTopics(text) {
  return new Set(Array.from(titleWords(text).join(" ").matchAll(/\b(week|chapter|unit|module)\s+(\d+)\b/g),
    ([, topic, number]) => `${topic} ${Number(number)}`));
}

function rankCanvasMaterials(overview, candidates, texts) {
  const instructions = extractCanvasHtmlText(overview.description).segments[0]?.text ?? "";
  const titleTerms = relevanceWords(overview.title);
  const titleSet = new Set(titleTerms);
  const queryCounts = wordCounts([...titleTerms, ...titleTerms, ...relevanceWords(instructions)]);
  const queryTopics = numberedTopics(overview.title);
  const documents = candidates.map((candidate) => {
    const sections = (texts.get(candidate) ?? []).map(({ text, page, slide }) => ({ page, slide, terms: relevanceWords(text) }));
    const label = relevanceWords(candidate.label);
    return { candidate, sections, label, counts: wordCounts([...label, ...sections.flatMap(({ terms }) => terms)]) };
  });
  const frequency = new Map();
  for (const { counts } of documents) {
    for (const term of counts.keys()) frequency.set(term, (frequency.get(term) ?? 0) + 1);
  }
  const inverseFrequency = (term) => 1 + Math.log((documents.length + 1) / ((frequency.get(term) ?? 0) + 1));
  const matchWeight = (term) => inverseFrequency(term) * (titleSet.has(term) ? 2 : 1);
  const query = tfIdfVector(queryCounts, inverseFrequency);

  return documents.map(({ candidate, sections, label, counts }, index) => {
    const direct = candidate.source === "direct";
    const titleMatches = [...titleSet].filter((term) => counts.has(term));
    const labelTopics = numberedTopics(candidate.label);
    const numberedMatch = [...queryTopics].some((topic) => labelTopics.has(topic));
    const keywords = Math.max(numberedMatch ? 1 : 0, titleSet.size ? titleMatches.length / titleSet.size : 0);
    const score = 0.45 * (moduleProximity[candidate.source] ?? 0)
      + 0.35 * cosineSimilarity(query, tfIdfVector(counts, inverseFrequency))
      + 0.15 * keywords + 0.05 * dateProximity(overview.date, candidate.metadata.date);

    let best;
    for (const { page, slide, terms } of sections) {
      const matches = [...new Set(terms)].filter((term) => queryCounts.has(term));
      matches.sort((first, second) => matchWeight(second) - matchWeight(first));
      const overlap = matches.reduce((sum, term) => sum + matchWeight(term), 0);
      if (overlap > (best?.overlap ?? 0)) best = { page, slide, term: matches[0], overlap };
    }
    const labelMatch = label.find((term) => titleSet.has(term));
    let { type, id, label: materialLabel, reason } = candidate;
    const location = best?.page ? `PDF page ${best.page}` : best?.slide ? `Slide ${best.slide}` : "";
    if (!direct && best) {
      const source = location || (type === "page" ? "Page text" : "Document text");
      reason = `${source} matches “${best.term}”`;
    } else if (!direct && labelMatch) {
      reason = `Title matches “${labelMatch}”`;
    } else if (direct && best) {
      reason = location ? `Linked in the overview · matching text on ${location.replace(/^Slide /, "slide ")}`
        : `Linked in the overview · text matches “${best.term}”`;
    }
    return { direct, index, score, link: { type, id, label: materialLabel, reason } };
  }).filter(({ direct, score }) => direct || score >= minimumCanvasRelevance)
    .sort((first, second) => Number(second.direct) - Number(first.direct)
      || (first.direct ? 0 : second.score - first.score) || first.index - second.index)
    .map(({ link }) => link);
}
