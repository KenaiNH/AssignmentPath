const canvasRankingVersion = "canvas-content-6";
const minimumCanvasRelevance = 0.25;
const materialPriority = { direct: 3, "named-module": 2, "same-module": 1 };
const materialContext = { neighbor: 0.15, filename: 0.15, "course-file": 0.08 };
const lectureBoilerplate = new Set(["lecture", "lectures", "slide", "slides"]);
const locationList = new Intl.ListFormat("en", { style: "long", type: "conjunction" });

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

function formatLectureLocations(numbers) {
  const ranges = [];
  for (const number of [...numbers].sort((first, second) => first - second)) {
    const last = ranges.at(-1);
    if (last && number === last.end + 1) last.end = number;
    else ranges.push({ start: number, end: number });
  }
  return locationList.format(ranges.map(({ start, end }) => start === end ? String(start) : `${start}–${end}`));
}

function lectureCoverageReason(coverage) {
  if (!coverage) return "";
  const { inspected, total, noText, timedOut, unit, ocrLimited, ocrRetry } = coverage;
  const details = [];
  if (inspected < total) details.push(`Checked ${inspected} of ${total} ${unit}s${timedOut ? " before the time limit" : ""}`);
  if (noText.length) {
    const locations = `${unit}${noText.length === 1 ? "" : "s"} ${formatLectureLocations(noText)}`;
    details.push(`No extractable text on ${locations}`);
  }
  if (ocrRetry) details.push("OCR was interrupted");
  else if (ocrLimited) details.push("OCR checked a limited sample");
  return details.join(". ");
}

function lectureWordPairs(text) {
  const words = titleWords(text);
  return new Set(words.slice(1).map((word, index) => `${words[index]} ${word}`));
}

function rankCanvasMaterials(overview, candidates, texts, lectureCoverage = new Map()) {
  const instructions = extractCanvasHtmlText(overview.description).segments[0]?.text ?? "";
  const titleTerms = relevanceWords(overview.title).filter((term) => !lectureBoilerplate.has(term));
  const titleSet = new Set(titleTerms);
  const queryCounts = wordCounts([...titleTerms, ...titleTerms,
    ...relevanceWords(instructions).filter((term) => !lectureBoilerplate.has(term))]);
  const phrases = [...new Set([...lectureWordPairs(overview.title), ...lectureWordPairs(instructions)])]
    .filter((phrase) => phrase.split(" ").every((term) => queryCounts.has(term)));
  const queryTopics = numberedTopics(overview.title);
  const documents = candidates.map((candidate) => {
    const sections = (texts.get(candidate) ?? []).map(({ text, page, slide, ocr }) => ({
      text, page, slide, ocr, terms: relevanceWords(text),
    }));
    const label = [...new Set(relevanceWords(`${candidate.label} ${candidate.metadata.filename ?? ""}`))];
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
    const priority = materialPriority[candidate.source] ?? 0;
    const titleMatches = [...titleSet].filter((term) => counts.has(term));
    const labelTopics = numberedTopics(`${candidate.label} ${candidate.metadata.filename ?? ""}`);
    const numberedMatch = [...queryTopics].some((topic) => labelTopics.has(topic));
    const keywords = Math.max(numberedMatch ? 1 : 0, titleSet.size ? titleMatches.length / titleSet.size : 0);

    let best;
    const locations = [];
    for (const { text, page, slide, ocr, terms } of sections) {
      const matches = [...new Set(terms)].filter((term) => queryCounts.has(term));
      if (!matches.length) continue;
      matches.sort((first, second) => matchWeight(second) - matchWeight(first));
      const overlap = matches.reduce((sum, term) => sum + matchWeight(term), 0);
      if (page || slide) {
        const similarity = cosineSimilarity(query, tfIdfVector(wordCounts(terms), inverseFrequency));
        locations.push({ text, number: page ?? slide, unit: page ? "PDF page" : "Slide", matches, similarity, overlap, ocr });
      } else if (overlap > (best?.overlap ?? 0)) {
        best = { term: matches[0], overlap };
      }
    }
    const topLocations = locations.sort((first, second) => second.similarity - first.similarity
      || second.overlap - first.overlap || first.number - second.number).slice(0, 3);
    const top = topLocations[0];
    const coverage = lectureCoverage.get(candidate);
    const lecture = coverage || sections.some(({ page, slide }) => page || slide);
    const similarity = lecture
      ? Math.max(top?.similarity ?? 0, cosineSimilarity(query, tfIdfVector(wordCounts(label), inverseFrequency)))
      : cosineSimilarity(query, tfIdfVector(counts, inverseFrequency));
    const score = (materialContext[candidate.source] ?? 0) + 0.35 * similarity
      + 0.15 * keywords + 0.05 * dateProximity(overview.date, candidate.metadata.date);
    const labelMatch = label.find((term) => titleSet.has(term))
      ?? (candidate.source === "filename" ? label.find((term) => queryCounts.has(term)) : undefined);
    let { type, id, label: materialLabel, reason } = candidate;
    if (top) {
      const commonTerm = top.matches.find((term) => topLocations.every(({ matches }) => matches.includes(term)));
      const pairs = phrases.length ? topLocations.map(({ text }) => lectureWordPairs(text)) : [];
      const phrase = phrases.find((value) => pairs.every((words) => words.has(value)));
      const numbers = formatLectureLocations(topLocations.map(({ number }) => number));
      const plural = topLocations.length > 1;
      const topic = phrase ?? commonTerm;
      const term = topic ? `“${topic}”` : "the overview";
      const match = `${top.unit}${plural ? "s" : ""} ${numbers} ${plural ? "match" : "matches"} ${term}`;
      reason = priority ? `${reason} · ${match}` : match;
      if (topLocations.some(({ ocr }) => ocr)) reason += " · Includes OCR text";
    } else if (!direct && best) {
      const source = type === "page" ? "Page text" : "Document text";
      const match = `${source} matches “${best.term}”`;
      reason = priority ? `${reason} · ${match}` : match;
    } else if (!direct && labelMatch) {
      const match = `Title matches “${labelMatch}”`;
      reason = priority ? `${reason} · ${match}` : match;
    } else if (direct && best) {
      reason = `Linked in the overview · text matches “${best.term}”`;
    }
    const detail = lectureCoverageReason(coverage);
    if (detail) reason += ` · ${detail}`;
    const relevant = priority || (score >= minimumCanvasRelevance && (candidate.source !== "course-file" || best || top));
    return { relevant, priority, direct, index, score, link: { type, id, label: materialLabel, reason } };
  }).filter(({ relevant }) => relevant)
    .sort((first, second) => second.priority - first.priority
      || (first.direct ? 0 : second.score - first.score) || first.index - second.index)
    .map(({ link }) => link);
}
