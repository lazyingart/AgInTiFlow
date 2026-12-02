import fs from "node:fs";
import crypto from "node:crypto";
import path from "node:path";
import { types } from "node:util";
import { redactSensitiveText, redactValue } from "./redaction.js";
import {
  canonicalizeShellCommand,
  hasActiveShellExpansion,
  parseTopLevelShellSequence,
  tokenizeShellWords,
} from "./shell-syntax.js";
import { firstJsonObject } from "./json-extraction.js";
import { deriveAdvisoryInvocationContract } from "./advisory-invocation.js";
import { isSensitiveWorkspacePath, createWorkspaceReadBoundarySync, readWorkspaceFileSnapshotSync } from "./workspace-read-boundary.js";
import { currentGoalRevisionBelongsToActiveTask } from "./goal-intent.js";
import { hasSavedEditReadbackEvents } from "./saved-text-edit.js";
import { readCommandMutationEvidence, testCommandSequenceIsCurrent } from "./command-mutation-evidence.js";

const CATEGORY_LABELS = {
  file: "file or workspace change",
  command: "command/check output",
  artifact: "durable artifact",
  browser: "browser or external UI state",
  git: "git/version-control action",
  publish: "publish/submit/deploy action",
  visual: "visual inspection or screenshot evidence",
  test: "successful discovered project test run",
};

const OBSERVATIONAL_GIT_ACTIONS = new Set(["diff", "log", "show", "status"]);
const RECOGNIZED_GIT_ACTIONS = [
  "add",
  "branch",
  "checkout",
  "clean",
  "commit",
  "diff",
  "log",
  "merge",
  "pull",
  "push",
  "pull-request",
  "rebase",
  "reset",
  "restore",
  "show",
  "status",
  "switch",
  "tag",
];

export function isObservationalGitAction(value = "") {
  return OBSERVATIONAL_GIT_ACTIONS.has(String(value || "").toLowerCase());
}

export function inferGitActionsFromCommand(value = "", { requireFailurePropagation = true } = {}) {
  // Expansion can execute a nested command that is not represented by the
  // outer command tokens. Do not turn ambiguous shell text into durable Git
  // evidence; the caller can rerun a bounded literal Git command instead.
  if (hasActiveShellExpansion(value)) return [];
  const sequence = parseTopLevelShellSequence(value);
  if (
    requireFailurePropagation &&
    (sequence.trailingSeparator ||
      (sequence.commands.length > 1 &&
        !sequence.separators.every((item) => item === "&&")))
  ) {
    return [];
  }
  const actions = [];
  for (const command of sequence.commands) {
    const tokens = tokenizeShellWords(command);
    if (!tokens.length) continue;
    const executable = String(tokens[0] || "").split(/[\\/]/).at(-1);
    if (
      (executable === "gh" && tokens[1] === "pr" && tokens[2] === "create") ||
      (executable === "glab" && tokens[1] === "mr" && tokens[2] === "create") ||
      (executable === "hub" && tokens[1] === "pull-request")
    ) {
      actions.push("pull-request");
      continue;
    }
    if (executable !== "git") continue;
    let index = 1;
    while (index < tokens.length) {
      const token = String(tokens[index] || "");
      if (["-C", "-c", "--git-dir", "--work-tree", "--namespace", "--exec-path"].includes(token)) {
        index += 2;
        continue;
      }
      if (/^--(?:git-dir|work-tree|namespace|exec-path)=/.test(token)) {
        index += 1;
        continue;
      }
      if (["--no-pager", "--paginate", "--literal-pathspecs", "--no-optional-locks", "--bare"].includes(token)) {
        index += 1;
        continue;
      }
      break;
    }
    const action = String(tokens[index] || "").toLowerCase();
    if (RECOGNIZED_GIT_ACTIONS.includes(action)) actions.push(action);
  }
  return actions;
}

const REQUIRED_GIT_ACTION_HEADS = {
  add: /^(?:git\s+add\b|stage\s+(?:the\s+)?(?:changes?|files?)\b)/,
  branch: /^(?:git\s+branch\b|(?:create|make)\s+(?:a\s+)?(?:git\s+)?branch\b(?!\s+(?:diagram|field|label|name|template)\b))/,
  checkout: /^(?:git\s+checkout\b|checkout\s+(?:the\s+)?(?:branch|revision|commit)\b)/,
  commit: /^(?:(?:git\s+)?commit\b(?!\s+(?:hash|history|message|object)\b)|(?:create|make)\s+(?:a\s+)?commit\b(?!\s+(?:hash|history|message|object|template)\b)|(?:the\s+)?(?:changes?|work|fix(?:es)?|code)\s+(?:is|are|be|gets?|got)\s+committed\b|提交代码)/,
  merge: /^(?:git\s+merge\b|merge\s+(?:the\s+)?(?:branch|changes?|commits?)\b|合并分支)/,
  pull: /^(?:git\s+pull\b|pull\s+(?:the\s+)?(?:latest|changes?)\b)/,
  push: /^(?:git\s+push\b|push\s+(?:(?:a|the)\s+)?(?:git\s+)?(?:changes?|commits?|branch|tag)\b|push\s+to\s+(?:git|github|the\s+repo(?:sitory)?)\b|(?:the\s+)?(?:changes?|work|fix(?:es)?|code|commits?|branch|tag)\s+(?:is|are|be|gets?|got)\s+pushed\b|推送)/,
  "pull-request": /^(?:(?:gh\s+pr|glab\s+mr)\s+create\b|hub\s+pull-request\b|(?:open|create|make|submit)\s+(?:(?:a|the)\s+)?(?:(?:github|gitlab)\s+)?(?:pull|merge)\s+request\b)/,
  restore: /^(?:git\s+restore\b)/,
  switch: /^(?:git\s+switch\b|switch\s+(?:to\s+)?(?:the\s+)?branch\b)/,
  tag: /^(?:git\s+tag\b|(?:create|make)\s+(?:a\s+)?(?:git\s+)?tag\b(?!\s+(?:field|label|name|template)\b))/,
};

const REQUIRED_GIT_ACTION_CONTINUATION_HEADS = new Map([
  ["stage", "add"],
  ["branch", "branch"],
  ["checkout", "checkout"],
  ["commit", "commit"],
  ["committed", "commit"],
  ["merge", "merge"],
  ["pull", "pull"],
  ["push", "push"],
  ["pushed", "push"],
  ["switch", "switch"],
  ["tag", "tag"],
]);

function gitActionRequestSentences(goal = "") {
  return normalizedText(stripForbiddenLanguage(goal))
    .split(/[\n.!?。！？]+/)
    .map((sentence) => sentence.trim())
    .filter(Boolean);
}

function gitActionRequestSegments(sentence = "") {
  return String(sentence || "")
    .replace(/\b(?:and\s+then|then|after\s+that|afterwards|finally|next)\b/g, ",")
    .replace(/(?:然后|然後|接着|接著|随后|隨後|最后|最後)/g, ",")
    .split(/(?:[,;，；]+|\s+(?:and|also)\s+|\s*&&\s*|(?:并且|並且|以及|再)\s*)/)
    .map((segment) => segment.trim())
    .filter(Boolean);
}

function stripGitActionRequestPreamble(clause = "") {
  let value = String(clause || "").trim();
  const preamble = /^(?:(?:and|also)\s+|(?:please|kindly|now)\s+|(?:can|could|would|will)\s+you\s+|i\s+(?:want|need|would\s+like)\s+you\s+to\s+|you\s+(?:must|should|need\s+to|have\s+to)\s+|(?:ensure|make\s+sure)(?:\s+that)?(?:\s+you)?\s+|(?:help|assist)\s+me(?:\s+to)?\s+|(?:run|execute|perform)\s+|(?:and|also|请你|請你|麻烦|麻煩|帮我|幫我|需要|必须|必須|运行|運行|执行|執行|请|請)\s*)/;
  while (preamble.test(value)) value = value.replace(preamble, "").trim();
  return value;
}

function requestedGitActionAtHead(value = "", { continuation = false } = {}) {
  const candidate = stripGitActionRequestPreamble(value);
  for (const [action, pattern] of Object.entries(REQUIRED_GIT_ACTION_HEADS)) {
    const match = candidate.match(pattern);
    if (match) return { action, match, candidate };
  }
  const bareMatch = candidate.match(/^([a-z]+)(?:\s+(?:it|them|this|that|these|those))?$/);
  if (bareMatch) {
    const action = REQUIRED_GIT_ACTION_CONTINUATION_HEADS.get(String(bareMatch[1] || ""));
    if (action) return { action, match: bareMatch, candidate };
  }
  if (continuation && !/^[a-z]+\s+\S+\s+(?:must|should|will|would|can|could|is|are|was|were|has|have|needs?|remains?|stays?)\b/.test(candidate)) {
    const match = candidate.match(/^([a-z]+)\b/);
    const action = REQUIRED_GIT_ACTION_CONTINUATION_HEADS.get(String(match?.[1] || ""));
    if (action) return { action, match, candidate };
  }
  return null;
}

function gitActionIsConditionalOnPendingChanges(segment = "", previousSegment = "", request = {}) {
  const candidate = String(request?.candidate || segment || "").trim();
  const context = `${String(previousSegment || "").trim()}, ${candidate}`;
  const changeSubject = "(?:changes?|edits?|modifications?|fix(?:es)?|files?|work)";
  const pendingState =
    "(?:remain(?:s|ing)?|exist(?:s)?|are\\s+(?:left|pending|uncommitted|staged|modified)|were\\s+made|have\\s+been\\s+made)";
  const explicitExistenceCondition = new RegExp(
    `\\b(?:only\\s+)?(?:if|when)\\s+(?:there\\s+(?:is|are)\\s+)?(?:any\\s+)?${changeSubject}(?:\\s+${pendingState})?\\b`,
    "i"
  );
  const anaphoricRemainderCondition =
    /\b(?:only\s+)?(?:if|when)\s+(?:any|some|one|ones|they|them|those)\s+(?:of\s+(?:them|those)\s+)?(?:remain(?:s|ing)?|are\s+(?:left|pending|uncommitted|staged|modified))\b/i;
  const dirtyWorktreeCondition =
    /\b(?:only\s+)?(?:if|when)\s+(?:the\s+)?(?:worktree|working\s+tree|repository|repo)\s+is\s+(?:dirty|not\s+clean)\b/i;
  const chinesePendingCondition =
    /(?:如果|若|如)(?:仍然|仍|还|還)?(?:有|存在)(?:任何)?(?:更改|改动|改動|变更|變更|修改|待提交内容|待提交內容)/u;
  if (
    explicitExistenceCondition.test(context) ||
    dirtyWorktreeCondition.test(context) ||
    chinesePendingCondition.test(context)
  ) {
    return true;
  }
  return anaphoricRemainderCondition.test(context) && new RegExp(`\\b${changeSubject}\\b`, "i").test(candidate);
}

function gitActionsRequestedBySentence(sentence = "") {
  const segments = gitActionRequestSegments(sentence);
  const requested = [];
  let actionSequenceActive = false;
  for (let index = 0; index < segments.length; index += 1) {
    const segment = segments[index];
    const request = requestedGitActionAtHead(segment, { continuation: actionSequenceActive });
    if (!request) continue;
    // A no-op-safe instruction such as "commit task-owned changes if any
    // remain" scopes what to do when a dirty tree exists; it does not require
    // manufacturing a fresh commit after an already-complete clean run.
    if (gitActionIsConditionalOnPendingChanges(segment, segments[index - 1], request)) continue;
    requested.push(request.action);
    actionSequenceActive = true;
  }
  return requested;
}

function inferRequiredGitActions(goal = "") {
  const requested = [];
  for (const sentence of gitActionRequestSentences(goal)) {
    requested.push(...gitActionsRequestedBySentence(sentence));
  }
  return unique(requested);
}

function missingRequiredGitActionSequence(required = [], observed = []) {
  let expected = (Array.isArray(required) ? required : [])
    .map((item) => String(item || "").toLowerCase())
    .filter(Boolean);
  if (
    expected.includes("commit") &&
    expected.includes("push") &&
    expected.lastIndexOf("push") < expected.lastIndexOf("commit")
  ) {
    expected = [...expected.filter((action) => action !== "push"), "push"];
  }
  const actual = (Array.isArray(observed) ? observed : [])
    .map((item) => String(item || "").toLowerCase())
    .filter(Boolean);
  let cursor = 0;
  for (let index = 0; index < expected.length; index += 1) {
    const observedIndex = actual.indexOf(expected[index], cursor);
    if (observedIndex < 0) {
      // A successful commit proves that an index was staged, even when the
      // preceding `git add` happened in an earlier partially successful shell
      // chain or the commit used `-a`. Preserve the requested add -> commit
      // order without forcing the model to repeat a completed commit.
      if (expected[index] === "add" && expected[index + 1] === "commit") {
        const commitIndex = actual.indexOf("commit", cursor);
        if (commitIndex >= 0) {
          cursor = commitIndex;
          continue;
        }
      }
      return expected.slice(index);
    }
    cursor = observedIndex + 1;
  }
  if (expected.at(-1) === "push") {
    const finalConsequentialAction = [...actual]
      .reverse()
      .find((action) => !isObservationalGitAction(action));
    if (finalConsequentialAction !== "push") return ["push"];
  }
  return [];
}

export function gitActionsSatisfyContract(contract = {}, actions = []) {
  const observed = (Array.isArray(actions) ? actions : []).map((item) => String(item || "").toLowerCase());
  const required = Array.isArray(contract.requiredGitActions)
    ? contract.requiredGitActions.map((item) => String(item || "").toLowerCase()).filter(Boolean)
    : [];
  if (required.length) return missingRequiredGitActionSequence(required, observed).length === 0;
  // A Git evidence requirement can be purely observational, for example when
  // a continuation asks to verify an existing commit while explicitly
  // forbidding another commit. Consequential actions remain governed by the
  // ordered requiredGitActions contract above.
  return observed.length > 0;
}

const PROJECT_TEST_PROFILES = new Set([
  "app",
  "code",
  "codebase",
  "data",
  "database",
  "devops",
  "large-codebase",
  "maintenance",
  "pipeline",
  "python",
  "qa",
]);

const PROFILE_REQUIREMENTS = {
  code: ["file", "command"],
  codebase: ["file", "command"],
  "large-codebase": ["file", "command"],
  app: ["file", "command"],
  android: ["file", "command"],
  ios: ["file", "command"],
  java: ["file", "command"],
  node: ["file", "command"],
  python: ["file", "command"],
  go: ["file", "command"],
  rust: ["file", "command"],
  dotnet: ["file", "command"],
  ruby: ["file", "command"],
  "c-cpp": ["file", "command"],
  php: ["file", "command"],
  latex: ["file", "command", "artifact"],
  website: ["browser"],
  design: ["artifact", "visual"],
  image: ["artifact", "visual"],
  slides: ["artifact"],
  word: ["file", "command", "artifact", "visual"],
  data: ["file", "command", "artifact"],
  qa: ["command"],
  review: ["command"],
  devops: ["command"],
  maintenance: ["command"],
  database: ["file", "command"],
  github: ["git"],
  supervision: ["command"],
  pipeline: ["command", "artifact"],
  aaps: ["file", "command"],
};

function compact(value = "", limit = 700) {
  const text = redactSensitiveText(String(value || "").replace(/\s+/g, " ").trim());
  if (!limit || text.length <= limit) return text;
  return `${text.slice(0, Math.max(0, limit - 18)).trimEnd()} ... [truncated]`;
}

function compactJson(value, limit = 900) {
  try {
    return compact(JSON.stringify(redactValue(value)), limit);
  } catch {
    return compact(String(value || ""), limit);
  }
}

function unique(items = []) {
  return [...new Set(items.filter(Boolean))];
}

function uniqueLimited(items = [], limit = 16) {
  return unique(items.map((item) => compact(item, 120)).filter(Boolean)).slice(0, limit);
}

function uniquePathList(items = [], limit = 16) {
  return unique(
    items
      .map((item) => String(item || "").trim())
      .filter(
        (item) =>
          item &&
          item.length <= 1024 &&
          !item.includes("\0") &&
          !/[\r\n]/u.test(item)
      )
  ).slice(0, limit);
}

function quotedTerms(text = "") {
  const terms = [];
  const patterns = [
    /“([^”]{1,80})”/g,
    /"([^"\n]{1,80})"/g,
    /'([^'\n]{1,80})'/g,
    /`([^`\n]{1,80})`/g,
  ];
  for (const pattern of patterns) {
    for (const match of String(text || "").matchAll(pattern)) {
      const term = String(match[1] || "").trim();
      if (!term || /[\\/]/.test(term)) continue;
      terms.push(term);
    }
  }
  return terms;
}

function looksLikeShellCommandLiteral(value = "") {
  const text = String(value || "").trim();
  if (!text || /[\r\n]/.test(text)) return false;
  const command = text.replace(/^(?:[A-Za-z_][A-Za-z0-9_]*=[^\s]+\s+)+/, "");
  const tokens = tokenizeShellWords(command);
  if (!tokens.length) return false;
  const executable = path.basename(String(tokens[0] || "")).toLowerCase();
  return new Set([
    "aginti",
    "bash",
    "bun",
    "cargo",
    "cmake",
    "curl",
    "dotnet",
    "ffmpeg",
    "git",
    "gh",
    "go",
    "java",
    "javac",
    "latexmk",
    "make",
    "node",
    "npm",
    "npx",
    "perl",
    "php",
    "pnpm",
    "pytest",
    "python",
    "python3",
    "ruby",
    "sh",
    "wget",
    "xelatex",
    "yarn",
    "zsh",
  ]).has(executable);
}

function indexFallsInsideInlineCommand(source = "", index = 0) {
  for (const match of String(source || "").matchAll(/`([^`\r\n]+)`/g)) {
    const start = Number(match.index || 0);
    const end = start + String(match[0] || "").length;
    if (index >= start && index < end && looksLikeShellCommandLiteral(match[1])) return true;
  }
  return false;
}

function splitInlineTerms(text = "") {
  return String(text || "")
    .split(/[、,，;；]/)
    .map((item) => item.replace(/[。.!！?？:：]/g, "").trim())
    .filter((item) => item.length >= 2 && item.length <= 40 && !/[\\/"'“”‘’`]/.test(item));
}

function trimForbiddenTail(tail = "") {
  let text = String(tail || "").trim();
  if (!text) return "";
  const stopPatterns = [
    /(?:^|[，,、\s])(?:并|且)?(?:末尾|最后|最後|保存|存到|写入|寫入|输出|輸出|完成后|完成後|运行|执行|執行|用命令|检查|檢查|验证|驗證|确认|確認|保留)/,
    /(?:^|[,\s])(?:and\s+)?(?:then|save|write|output|run|execute|check|verify|confirm|after)\b/i,
  ];
  const stops = stopPatterns.map((pattern) => text.search(pattern)).filter((index) => index >= 0);
  if (stops.length) text = text.slice(0, Math.min(...stops)).trim();
  return text.replace(/[，,、;；:\s]+$/g, "").trim();
}

function forbiddenTails(text = "") {
  const tails = [];
  const source = String(text || "");
  const patterns = [
    /(?:不要(?:写|寫)成|不得(?:写|寫)成|禁止(?:写|寫)成)\s*([^，,。；;\n]+)/g,
    /(?:(?:不要|不得|禁止)(?:(?:写|寫)(?!成)|包含|提到)|(?:确认|確認)[^。；;\n]{0,40}?(?:没有|沒有))\s*([^。；;\n]+)/g,
    /\b(?:do not|don't|dont|must not|never)\s+(?:write|include|mention|contain)\s+([^.\n;]+)/gi,
  ];
  for (const pattern of patterns) {
    for (const match of source.matchAll(pattern)) {
      const tail = trimForbiddenTail(match[1] || "");
      if (tail) tails.push(tail);
    }
  }
  return tails;
}

function normalizeWrappedNegativePrefixes(goal = "") {
  return String(goal || "").replace(
    /\b(do|must|should)\s*\r?\n\s*not\b/giu,
    "$1 not"
  );
}

function normalizeSoftLineWraps(goal = "") {
  return normalizeWrappedNegativePrefixes(goal).replace(
    /([A-Za-z0-9,])[ \t]*\r?\n[ \t]*(?=[a-z])/g,
    "$1 "
  );
}

// A preservation clause is input authority, not a second output declaration.
// Mask only that occurrence: an earlier explicit request to create/deliver the
// same path still remains an output. Filenames containing verbs are not actions.
function withoutFilePathMentions(text = "") {
  return String(text).replace(
    /["'`][^"'`\n]+\.[a-z0-9]{1,8}["'`]|[\p{L}\p{M}\p{N}_./~\-]+\.[a-z0-9]{1,8}\b/giu,
    match => " ".repeat(match.length)
  );
}

function outputIntentSyntax(text) {
  const maskedPaths = withoutFilePathMentions(text);
  const closers = { '"': '"', "'": "'", "`": "`", "“": "”", "‘": "’", "「": "」", "『": "』" };
  const boundaries = [], quotes = [];
  let quote = "", quoteStart = -1;
  for (let offset = 0; offset < text.length; offset++) {
    const character = text[offset];
    if (character === "\\") { offset++;continue; }
    if (quote) {
      if (character === quote) { quotes.push({ start: quoteStart, end: offset + 1 });quote = ""; }
      continue;
    }
    if (Object.hasOwn(closers, character) && !(character === "'" && /[\p{L}\p{N}]/u.test(text[offset - 1] || "") && /[\p{L}\p{N}]/u.test(text[offset + 1] || ""))) { quote = closers[character];quoteStart = offset;continue; }
    if (/[!?。！？;；\n]/u.test(character) || character === "." && maskedPaths[offset] === "." && /\s|$/.test(text[offset + 1] || "")) {
      boundaries.push(offset);
    }
  }
  if (quote) quotes.push({ start: quoteStart, end: text.length });
  return { boundaries, quotes };
}

function outputIntentClauseAt(text, index) {
  const syntax = outputIntentSyntax(text);
  let start = 0;
  for (const boundary of syntax.boundaries) {
    if (boundary >= index) break;
    start = boundary + 1;
  }
  return { start, quoted: syntax.quotes.some(range => range.start < index && range.end > index) };
}

function withoutExplanatoryLiteralData(goal = "") {
  const source = String(goal || ""), ranges = outputIntentSyntax(source).quotes;
  let text = source;
  for (const range of [...ranges].reverse()) {
    const prefix = source.slice(Math.max(0, range.start - 180), range.start);
    if (!/\b(?:explain|describe|translate|quote|paraphrase|summari[sz]e)\s+(?:(?:the|this|following|supplied)\s+)*(?:sentence|phrase|text|quotation|example|instruction)\s*[:：]?\s*$|(?:解释|解釋|翻译|翻譯|引用)(?:这句|這句|该句|該句|句子|短语|短語|例句)\s*[:：]?\s*$/iu.test(prefix)) continue;
    text = text.slice(0, range.start) + source.slice(range.start, range.end).replace(/[^\r\n]/g, " ") + text.slice(range.end);
  }
  return text;
}

// Same-length intent projection only. The user's original goal/content remains
// in history and semantic constraints. Describing a workflow inside a named
// text artifact is not authority to execute that workflow.
function textArtifactExecutionView(goal = "") {
  const source = withoutExplanatoryLiteralData(goal);
  if (source.length > 16384 || !source.isWellFormed()) return source;
  const syntax = outputIntentSyntax(source), spans = [];
  const quoted = index => syntax.quotes.some(range => range.start < index && range.end > index);
  const topics = /\b(?:covering|about|describing|explaining)\s+|(?:内容|內容)(?:涵盖|涵蓋|包括|包含|为|為|是)\s*|(?:内容|本文)(?:には|は|に)\s*/giu;
  for (const match of source.matchAll(topics)) {
    if (quoted(match.index)) continue;
    const paragraph = source.lastIndexOf("\n\n", match.index);
    const offset = Math.max(paragraph < 0 ? 0 : paragraph + 2, match.index - 512, 0);
    const prefix = source.slice(offset, match.index), actionPrefix = withoutFilePathMentions(prefix);
    const owner = [...actionPrefix.matchAll(/\b(?:create|write|save|make|generate)\b|创建|建立|写入|寫入|生成|保存|作成|書いて/giu)]
      .some(action => !quoted(offset + action.index));
    if (!owner || !/["'`][^"'`\r\n]{1,220}\.(?:md|txt)["'`]|[\p{L}\p{M}\p{N}_./~\-]+\.(?:md|txt)\b/iu.test(prefix)) continue;
    if (/^(?:covering|about)\b/iu.test(match[0]) && !/\b(?:checklist|guide|note|summary|report|document(?:ation)?|tutorial|article|outline|readme)\b/iu.test(prefix)) continue;
    const start = match.index + match[0].length;
    let end = syntax.boundaries.find(index => index >= start) ?? source.length;
    const body = source.slice(start, end), howTo = /^(?:how\s+to|how\s+(?:we|you|one)\s+(?:can|should|could))\b/iu.test(body);
    const independent = /\b(?:then|also|but|next|finally|afterwards|and\s+(?:then|also|actually|now|please))\s+(?:please\s+)?(?:run|execute|read|inspect|check|verify|validate|search|browse|open|create|write|build|test|compile|install|publish|deploy|commit|push|delete|remove)\b|(?:然后|然後|接着|接著|并且|並且)(?:实际|實際|请|請)?(?:运行|運行|执行|執行|读取|讀取|检查|檢查|验证|驗證|创建|建立|生成|发布|發布|安装|安裝)|(?:その後|次に|それから)/giu;
    for (const next of body.matchAll(independent)) if (!quoted(start + next.index)) { end = Math.min(end, start + next.index); break; }
    if (!howTo) {
      const additions = /\band\s+(?:run|execute|read|inspect|check|verify|validate|search|browse|open|create|write|build|test|compile|install|publish|deploy|commit|push|delete|remove)\b/giu;
      for (const next of body.matchAll(additions)) {
        const rest = body.slice(next.index + next[0].length).trim();
        if (!rest || /^[,，]/u.test(rest) || quoted(start + next.index)) continue;
        end = Math.min(end, start + next.index); break;
      }
    }
    if (end > start) spans.push({ start, end });
  }
  let text = source;
  for (const span of spans.reverse()) text = text.slice(0, span.start) + source.slice(span.start, span.end).replace(/[^\r\n]/g, " ") + text.slice(span.end);
  return text;
}

// Preservation is not an artifact-format catalog. A literal file may be source
// code, a dotfile or an extensionless name. Parse only bounded explicit lists;
// prose, URLs, globs and command strings do not become file authority.
// Preserve spelling/code points, including combining marks. These are lexical
// references, never permission to traverse outside the actual workspace guard.
const PRESERVATION_QUOTED_FILE_TOKEN = "(?:「[^「」\\r\\n]{1,220}」|『[^『』\\r\\n]{1,220}』|[\"'\\x60][^\"'\\x60\\r\\n]{1,220}[\"'\\x60])";
const PRESERVATION_BARE_FILE_TOKEN = "[\\p{L}\\p{M}\\p{N}_./~\\-]{0,219}[\\p{L}\\p{M}\\p{N}_~\\-]";
const PRESERVATION_FILE_TOKEN = "(?:" + PRESERVATION_QUOTED_FILE_TOKEN + "|" + PRESERVATION_BARE_FILE_TOKEN + "(?![\\p{L}\\p{M}\\p{N}_/~\\-]|\\.(?!\\s|$)))";
const PRESERVATION_FILE_MEMBER_PREFIX = "(?:(?:the|my|our)\\s+)?(?:(?:existing|original|current|source|input|raw|supplied)\\s+){0,3}(?:files?\\s+)?";
const PRESERVATION_FILE_MEMBER = PRESERVATION_FILE_MEMBER_PREFIX + PRESERVATION_FILE_TOKEN;
const PRESERVATION_FILE_SEPARATOR = "\\s*(?:,\\s*(?:(?:and|or)\\s+)?|\\s+(?:and|or)\\s+|[、，]|和|及び|および|と|及|与|與|或)\\s*";
const PRESERVATION_FILE_LIST = PRESERVATION_FILE_MEMBER + "(?:" + PRESERVATION_FILE_SEPARATOR + PRESERVATION_FILE_MEMBER + "){0,15}";
// Here the complete Japanese imperative supplies the right boundary. A kana
// particle may abut the path; the general token must still forbid partial names.
const JAPANESE_BARE_FILE_TOKEN = "(?:(?!(?:は|を|に|だけ)(?:そのまま|変更|編集|更新|上書き|書き換え|削除|移動|リネーム|新規|作成|生成|保存|出力|要約|読|参照)|(?:及び|および|和|と|及|与|與|或)(?=[\"'\\x60「『]))[\\p{L}\\p{M}\\p{N}_./~\\-]){1,220}";
const JAPANESE_FILE_MEMBER = PRESERVATION_FILE_MEMBER_PREFIX + "(?:" + PRESERVATION_QUOTED_FILE_TOKEN + "|" + JAPANESE_BARE_FILE_TOKEN + ")";
const JAPANESE_FILE_LIST = JAPANESE_FILE_MEMBER + "(?:" + PRESERVATION_FILE_SEPARATOR + JAPANESE_FILE_MEMBER + "){0,15}";
const EXPLICIT_OUTPUT_FILE_LIST_HEADER =
  /^(?:#+\s*)?(?:(?:required|final|expected|declared|target|pilot|deliverable)\s+)*(?:create|created files?|files? to create|outputs?|output structure|required outputs?|artifacts?|deliverables?|generated files?|writer requirements|renderer requirements|生成文件|输出结构|輸出結構|输出文件|輸出文件|创建文件|建立文件)(?:\s+(?:outputs?|artifacts?|deliverables?))?\s*[：:]?\s*$/i;

function preservationFileReferences(body = "") {
  const source = String(body || "").trim();
  if (!source || source.length > 8192) return [];
  const references = [], prefix = new RegExp("^" + PRESERVATION_FILE_MEMBER_PREFIX, "iu");
  const separator = new RegExp("^" + PRESERVATION_FILE_SEPARATOR, "iu");
  const token = new RegExp("^" + PRESERVATION_FILE_TOKEN + "$", "iu");
  const completeName = value => /(?:^|\/)(?:[^/]*\.[\p{L}\p{M}\p{N}_-]+|[A-Z][A-Z0-9_-]*)$/u.test(value);
  const nextName = value => {
    const rest = value.replace(prefix, "");
    return /^["'\x60「『]/u.test(rest) || completeName(rest.match(/^[\p{L}\p{M}\p{N}_./~\-]+/u)?.[0] || "");
  };
  let offset = 0, members = 0;
  while (offset < source.length) {
    if (++members > 16) return [];
    offset += source.slice(offset).match(prefix)[0].length;
    const index = offset, tail = source.slice(offset);
    let literal;
    if (/^["'\x60「『]/u.test(tail)) {
      const closer = ({ "「": "」", "『": "』" })[tail[0]] || tail[0], end = tail.indexOf(closer, 1);
      if (end < 0 || end > 221) return [];
      literal = tail.slice(0, end + 1);
    } else {
      const cluster = tail.match(/^[\p{L}\p{M}\p{N}_./~\-]+/u)?.[0];
      if (!cluster) return [];
      let end = cluster.length;
      // A conjunction between complete unquoted file names is list syntax.
      // Keep kana within a basename (週次と月次.md); quotes preserve an entire
      // literal that intentionally contains an otherwise ambiguous list.
      for (const join of cluster.matchAll(/及び|および|和|と|及|与|與|或/gu)) {
        if (completeName(cluster.slice(0, join.index)) && nextName(tail.slice(join.index + join[0].length))) { end = join.index; break; }
      }
      literal = tail.slice(0, end);
    }
    if (!token.test(literal)) return [];
    offset += literal.length;
    if (offset < source.length) {
      const join = source.slice(offset).match(separator);
      if (!join?.[0]) return [];
      offset += join[0].length;
      if (offset === source.length) return [];
    }
    const quoted = /^["'\x60「『]/.test(literal);
    if (quoted && literal.at(-1) !== ({ "「": "」", "『": "』" }[literal[0]] || literal[0])) continue;
    const candidate = quoted ? literal.slice(1, -1) : literal.replace(/\.+$/, "");
    if (!candidate || !candidate.isWellFormed() || candidate.length > 220 ||
        /[\x00-\x1f\x7f<>|;&$*?{}\[\]]/.test(candidate) ||
        /^(?:[a-z][a-z0-9+.-]*:|[-])/i.test(candidate) ||
        /^(?:\.{1,2}|~|\/)$/.test(candidate)) continue;
    if (quoted) {
      if (/\s/.test(candidate) && looksLikeShellCommandLiteral(candidate)) continue;
    } else {
      if (!/[./]/.test(candidate) && !/^[A-Z][A-Za-z0-9_-]*$/.test(candidate)) continue;
      if (!/[./]/.test(candidate) && /^(?:the|my|our|a|an|and|or|it|them|this|that|these|those|all|everything|anything|files?|inputs?|outputs?|sources?|tests?|code|data|contents?)$/i.test(candidate)) continue;
    }
    references.push({ path: candidate, index, length: literal.length });
  }
  return references;
}

function literalFileReferencePattern(candidate = "") {
  const escaped = candidate.replace(/[.*+?^$(){}|[\]\\]/g, "\\$&");
  const bare = !/\s/.test(candidate) && (/[./]/.test(candidate) || /^[A-Z]/.test(candidate))
    ? "|(?<![\\w./~\\-\\u4e00-\\u9fff])" + escaped + "(?![\\w/~\\-\\u4e00-\\u9fff]|\\.(?!\\s|$))"
    : "";
  return new RegExp("([\"'\\x60])" + escaped + "\\1|「" + escaped + "」|『" + escaped + "』" + bare, "g");
}

function withoutLiteralFileReferences(text = "", candidates = []) {
  let source = String(text || "");
  for (const candidate of candidates) source = source.replace(literalFileReferencePattern(candidate), match => " ".repeat(match.length));
  return source;
}

function japaneseFileIntentClauses(goal = "") {
  // Literal targets and complete imperative endings only. Partial attributes,
  // conditionals, quoted examples and pronouns grant no whole-file authority.
  const source = String(goal || "");
  if (!/(?:を|は|に|だけ)\s*(?:そのまま|変更|編集|更新|上書き|書き換え|削除|移動|リネーム|新規|作成|生成|保存|出力|要約|読|参照)/u.test(source)) return [];
  const ranges = [], closers = { '"': '"', "'": "'", "`": "`", "“": "”", "‘": "’", "「": "」", "『": "』" };
  let quote = "", start = 0;
  for (let index = 0; index < source.length; index++) {
    const char = source[index];
    if (quote) {
      if (char === "\\") { index++; continue; }
      if (char === quote) { ranges.push([start, index + 1]); quote = ""; }
    } else if (Object.hasOwn(closers, char) && !(char === "'" && /[\p{L}\p{N}_]/u.test(source[index - 1] || "") && /[\p{L}\p{N}_]/u.test(source[index + 1] || ""))) {
      start = index; quote = closers[char];
    }
  }
  if (quote) ranges.push([start, source.length]);
  const starts = "(?:^|[。!?！？;；\\n,，、]|\\s+)(?:(?:その後|そして|ただし)\\s*)?(?:元の\\s*)?";
  const nextTarget = "\\s+" + JAPANESE_FILE_MEMBER + "\\s*(?:は|を|に|だけ)";
  const end = "(?=\\s*(?:$|[。!?！？;；\\n,，、]|その後|そして|ただし)|" + nextTarget + ")";
  const request = "(?:してください|して(?:ください)?|する|し|してから)?";
  const entries = [
    ["preserve", "(?:は|を)\\s*(?:(?:変更|編集|更新|上書き|書き換え|削除|移動|リネーム)(?:しない(?:で)?(?:ください)?|せず(?:に)?|しては(?:いけない|だめ))|そのまま(?:残して(?:ください)?|保持して(?:ください)?|にして(?:おいて)?ください))"],
    ["create", "(?:を|だけを|だけ)\\s*(?:新規(?:に)?(?:作成|生成)|作成|生成|保存|出力)" + request],
    ["create", "に\\s*(?:要約|保存|出力)" + request],
    ["update", "(?:を|だけを|だけ)\\s*(?:更新|編集|変更|書き換え|上書き)" + request],
    ["read", "(?:を|は)\\s*(?:読み取(?:り|る|って(?:ください)?)|読(?:む|んで(?:ください)?)|参照(?:して(?:ください)?|する)|読み込(?:み|む|んで(?:ください)?))"],
  ];
  const clauses = [];
  for (const [kind, action] of entries) {
    // Atomic lookahead capture: a malformed ending must not backtrack over
    // exponentially many ways of partitioning unspaced Unicode conjunctions.
    const pattern = new RegExp(starts + "((?=(" + JAPANESE_FILE_LIST + "))\\2)\\s*" + action + end, "gu");
    for (const match of source.matchAll(pattern)) {
      const index = match.index + match[0].indexOf(match[1]);
      if (ranges.some(([from, to]) => index > from && index < to) || !preservationFileReferences(match[1]).length) continue;
      clauses.push({ index: match.index, length: match[0].length, body: match[1], kind });
    }
  }
  return clauses.sort((a, b) => a.index - b.index);
}

function namedPreservationBody(body = "") {
  // A terminal collective is not a filename, nor new authority over unnamed
  // paths. Keep only the explicit bounded list for read/preservation checks.
  return String(body || "").trim().replace(
    /\s*(?:(?:,\s*)?(?:and|as\s+well\s+as)\s+|,\s*)(?:(?:(?:all|the|any|every)\s+)?(?:other|remaining|unrelated)\s+files?|everything\s+else|the\s+rest(?:\s+of\s+the\s+files)?)\s*$/i,
    ""
  ).trim();
}

function filePreservationClauses(goal = "", { includeUnnamedIntent = false } = {}) {
  const source = String(goal || "");
  const clauses = japaneseFileIntentClauses(source).filter(clause => clause.kind === "preserve")
    .map(({ kind, ...clause }) => ({ ...clause, directProhibition: true }));
  const patterns = [
    /\b(?:keep(?:ing)?|leav(?:e|ing)|preserv(?:e|ing)|retain(?:ing)?)\s+([^;；。!?！？]{1,400}?)\s+(?:unchanged|unmodified|untouched|intact|as[- ]is|as (?:it is|they are)|read[- ]only)\b/gi,
    new RegExp("(?:^|[\\n;；。!?！？,，]|\\.\\s+)\\s*(?:(?:and|then|but|please|kindly)\\s+){0,2}(?:(?:can|could|would|will)\\s+you\\s+(?:please\\s+)?)?leav(?:e|ing)\\s+(" + PRESERVATION_FILE_LIST + ")\\s+alone\\b", "giu"),
    /(?:保持|保留|維持|维持)\s*([^;；。!?！？]{1,400}?)\s*(?:不变|不變|原样|原樣|不修改)/g,
    new RegExp("(" + PRESERVATION_FILE_TOKEN + ")\\s+(?:must\\s+)?(?:remain|stay)\\s+(?:unchanged|unmodified|untouched|intact|read[- ]only)\\b", "giu"),
  ];
  for (const pattern of patterns) for (const match of source.matchAll(pattern)) {
    if (outputIntentClauseAt(source, match.index).quoted) continue;
    const body = namedPreservationBody(match[1]);
    const references = preservationFileReferences(body);
    if (!references.length && !includeUnnamedIntent) continue;
    // Unnamed/wildcard/format preservation can suppress false output intent,
    // but never supplies a literal path or read/mutation authority.
    let bodyActions = references.length ? body : withoutFilePathMentions(body);
    for (const reference of [...references].reverse()) bodyActions = bodyActions.slice(0, reference.index) + " ".repeat(reference.length) + bodyActions.slice(reference.index + reference.length);
    // Do not mask a different positive instruction embedded in a long clause.
    if (/\b(?:save|write|create|update|modify|edit|generate|output|replace)\b|保存|写入|寫入|创建|建立|生成|更新|修改|编辑|編輯/i.test(bodyActions)) continue;
    clauses.push({ index: match.index, length: match[0].length, body });
  }
  // Direct prohibitions name the same input authority as "leave X unchanged".
  // Consume only a bounded file list, not the rest of the instruction: a later
  // positive action must remain an output. A mention of a command/field or a
  // restriction on only part of a file is not a whole-file preservation clause.
  const clauseEnd = "(?=\\s*(?:$|[.;!?。！？；\\n,，]|\\b(?:and|but|then|instead)\\b))";
  const prohibitedPaths = [
    new RegExp("\\b(?:(?:do|must|should)\\s+not|don't|dont|never)\\s+(?:modify|edit|change|overwrite|rewrite|replace|delete|remove|rename|touch)\\s+(" + PRESERVATION_FILE_LIST + ")" + clauseEnd, "giu"),
    new RegExp("(?:不要|请勿|請勿|不得|禁止|别|別)\\s*(?:改动|改動|修改|更改|编辑|編輯|覆盖|覆蓋|重写|重寫|删除|刪除|移除|重命名|改)\\s*(" + PRESERVATION_FILE_LIST + ")" + clauseEnd, "giu"),
  ];
  for (const pattern of prohibitedPaths) for (const match of source.matchAll(pattern)) {
    if (!preservationFileReferences(match[1]).length) continue;
    clauses.push({ index: match.index, length: match[0].length, body: match[1], directProhibition: true });
  }
  return clauses;
}

function explicitCopySourceEditPositions(source, sourcePath) {
  const positions = [];
  for (const match of source.matchAll(literalFileReferencePattern(sourcePath))) {
    if (!preservationFileReferences(match[0]).some(reference => normalizedContractPath(reference.path) === sourcePath)) continue;
    const clause = outputIntentClauseAt(source, match.index);
    const before = source.slice(clause.start, match.index);
    if (clause.quoted || /\b(?:explain|describe|discuss|suggest|quote|say|example|suppose|imagine|if|when|unless)\b|如果|假如|解释|解釋|说明|説明|例として|もし/iu.test(before)) continue;
    const directEdit = /(?:^|[.;!?。！？；,，\n]|\b(?:and|then|also)\b)\s*(?:(?:please|kindly|could you|can you|would you)\s+)?(?:update|edit|modify|patch|fix|repair|rewrite|replace|overwrite|write|save|create|change)\s+(?:(?:the|original|existing|source|file)\s+){0,3}$/iu.test(before);
    const fieldEdit = /(?:^|[.;!?。！？；,，\n]|\b(?:and|then|also)\b)\s*(?:(?:please|kindly|could you|can you|would you)\s+)?(?:update|edit|modify|patch|fix|repair|rewrite|replace|change)\s+(?:(?:the|a|an|original|existing|source|project)\s+){0,3}(?:title|heading|name|value|label|field|text|contents?|words?|phrase|lines?|paragraphs?|sentences?|sections?|status|code|identifier|configuration|settings?|numbers?|dates?)\s+(?:in|inside|within|of)\s+$/iu.test(before);
    const chineseEdit = /(?:^|[。！？；，\n])\s*(?:先|首先|然后|然後|再|然后再|然後再)?\s*(?:请|請)?(?:修改|更新|编辑|編輯|更改|重写|重寫|替换|替換|覆盖|覆蓋|写入|寫入|创建|建立)\s*$/u.test(before);
    if (directEdit || fieldEdit || chineseEdit) positions.push(match.index);
    if (positions.length >= 64) break;
  }
  for (const clause of japaneseFileIntentClauses(source).filter(item => item.kind === "update")) {
    const start = source.indexOf(clause.body, clause.index);
    if (start < clause.index || start + clause.body.length > clause.index + clause.length) continue;
    for (const reference of preservationFileReferences(clause.body)) if (normalizedContractPath(reference.path) === sourcePath) positions.push(start + reference.index);
  }
  return positions;
}

function copyDestinationLiteralReplacement(source, pair, span, edits) {
  if (pair.sourceMayChange || edits.length !== 1) return null;
  const reference = [...source.matchAll(literalFileReferencePattern(pair.destinationPath))].find(match => match.index === edits[0]);
  if (!reference) return null;
  const between = source.slice(span.end, reference.index);
  const verbs = [...between.matchAll(/\b(?:update|edit|modify|patch|fix|repair|rewrite|replace|overwrite|write|save|create|change|add|append|delete|remove)\b/giu)];
  if (verbs.length !== 1 || !/^[\s.,;!?。！？；]*(?:(?:and|then|also|please|kindly)\s+)*$/iu.test(between.slice(0, verbs[0].index))) return null;
  const start = reference.index + reference[0].length;
  const literal = '(?:"([^"\\\\\\r\\n]{1,160})"|`([^`\\\\\\r\\n]{1,160})`|([^.;!?。！？；\\r\\n"`\\\\]{1,160}?))';
  const match = source.slice(start).match(new RegExp('^\\s+from\\s+' + literal + '\\s+to\\s+' + literal + '(?=\\s*(?:$|[.;!?。！？；\\r\\n]))', 'iu'));
  if (!match) return null;
  const search = match[1] ?? match[2] ?? match[3].trim(), replace = match[4] ?? match[5] ?? match[6].trim();
  if (!search.trim() || !replace.trim() || search === replace || !search.isWellFormed() || !replace.isWellFormed() ||
      [search, replace].some(value => Buffer.byteLength(value) > 512 || /[\x00-\x1f\x7f]/u.test(value)) ||
      [match[3], match[6]].some(value => value && /\b(?:from|to|and|then|unless|if)\b/iu.test(value))) return null;
  // An unparsed additional edit must not be collapsed into this one exact
  // replacement. General copy/edit tasks retain native ordered-phase proof.
  const end = start + match[0].length;
  let rest = source.slice(0, span.start) + " ".repeat(end - span.start) + source.slice(end);
  for (const clause of filePreservationClauses(source)) rest = rest.slice(0, clause.index) + " ".repeat(clause.length) + rest.slice(clause.index + clause.length);
  if (/\b(?:write|create|generate|edit|modify|patch|repair|rewrite|replace|overwrite|change|update|add|append|delete|remove)\b|修改|更新|编辑|編輯|更改|重写|重寫|替换|替換|追加|削除/iu.test(stripForbiddenLanguage(rest))) return null;
  return { search, replace };
}

function namedCopyIntent(goal = "") {
  const source = String(goal || ""), pairs = [], spans = [];
  const file = "(" + PRESERVATION_FILE_TOKEN + ")";
  const files = "(" + PRESERVATION_FILE_LIST + ")";
  const end = "(?=\\s*(?:$|[.,;!?。！？；，\\n]|\\b(?:and|then|but|without|leave|keep|again)\\b))";
  const patterns = [
    [new RegExp("\\b(?:copy|duplicate|back\\s+up|backup)\\s+(?:from\\s+)?" + file + "\\s+(?:to|as|into)\\s+" + files + end, "giu"), false],
    [new RegExp("\\b(?:make|create)\\s+(?:(?:a|an|the|new|exact|byte-identical)\\s+){0,3}(?:copy|backup)\\s+of\\s+" + file + "\\s+(?:to|as|into)\\s+" + files + end, "giu"), false],
    [new RegExp("\\b(?:create|write|save)\\s+" + file + "\\s+with\\s+(?:the\\s+)?(?:exact|identical|unchanged)\\s+(?:contents?|bytes)\\s+of\\s+" + file + end, "giu"), true],
    [new RegExp("(?:复制|複製)\\s*" + file + "\\s*(?:到|为|為|成)\\s*" + file + end, "gu"), false],
    [new RegExp("(?:把|将|將)\\s*" + file + "\\s*(?:原样|原樣)?(?:复制|複製)(?:到|为|為|成)\\s*" + file + end, "gu"), false],
    [new RegExp(file + "\\s*を\\s*" + file + "\\s*にコピー(?:してください|する|して)?[。]?", "gu"), false],
  ];
  for (const [pattern, reverse] of patterns) for (const match of source.matchAll(pattern)) {
    const clause = outputIntentClauseAt(source, match.index);
    const lead = source.slice(clause.start, match.index);
    if (clause.quoted || /\b(?:explain|describe|discuss|quote|say|print|echo|example|suppose|imagine|if|when)\b|如果|假如|解释|解釋|说明|説明|例として|もし/u.test(lead.toLowerCase())) continue;
    const direct = lead.split(/[,，]|\b(?:and|then|also)\b/iu).at(-1).trim();
    if (!/^(?:(?:\s*(?:please|kindly|could you|can you|would you|I want you to|I need you to|请|請|然后|然後|然后再|然後再|その後|そして|どうぞ))\s*)*$/iu.test(direct)) continue;
    const a = preservationFileReferences(match[1]), b = preservationFileReferences(match[2]);
    if (a.length !== 1 || !b.length || reverse && b.length !== 1) continue;
    if (spans.some(span => match.index < span.end && match.index + match[0].length > span.start)) continue;
    const sourcePath = normalizedContractPath((reverse ? b : a)[0].path);
    for (const destination of reverse ? a : b) pairs.push({ sourcePath, destinationPath: normalizedContractPath(destination.path) });
    spans.push({ start: match.index, end: match.index + match[0].length,
      sourceToken: reverse ? match[2] : match[1], destinationToken: reverse ? match[1] : match[2] });
  }
  // A backup before a separately requested source edit binds the earlier
  // native snapshot, not the edited final source. Copy alone grants no edit.
  if (pairs.length) {
    let remainder = source;
    for (const span of [...spans].sort((a, b) => b.start - a.start)) remainder = remainder.slice(0, span.start) + " ".repeat(span.end - span.start) + remainder.slice(span.end);
    for (const pair of pairs) {
      const edits = explicitCopySourceEditPositions(remainder, pair.sourcePath);
      const span = spans.find(item => preservationFileReferences(item.sourceToken).some(reference => normalizedContractPath(reference.path) === pair.sourcePath) &&
        preservationFileReferences(item.destinationToken).some(reference => normalizedContractPath(reference.path) === pair.destinationPath));
      if (edits.length) {
        pair.sourceMayChange = true;
        if (span && edits.some(index => index < span.start)) pair.sourceEditBeforeCopy = true;
      }
      const destinationEdits = span ? explicitCopySourceEditPositions(remainder, pair.destinationPath).filter(index => index >= span.end) : [];
      if (destinationEdits.length) {
        pair.destinationMayChange = true;
        const replacement = copyDestinationLiteralReplacement(source, pair, span, destinationEdits);
        if (replacement) pair.destinationReplacement = replacement;
      }
    }
  }
  return { pairs: pairs.slice(0, 16), overflow: pairs.length > 16, spans };
}

function normalizeFileCreationIntent(goal = "", transformSources = null) {
  let source = String(goal || "");
  const copies = namedCopyIntent(source);
  for (const pair of copies.pairs) if (!pair.sourceMayChange) transformSources?.add(path.posix.normalize(pair.sourcePath));
  for (const span of [...copies.spans].sort((a, b) => b.start - a.start)) {
    source = source.slice(0, span.start) + `read ${span.sourceToken} and create ${span.destinationToken} ` + source.slice(span.end);
  }
  // Named transforms give their operands distinct roles. Normalize only a
  // bounded, affirmative request with actual source and destination filenames;
  // command literals, examples, negation and unnamed prose keep their meaning.
  const extension = /\.(?:md|txt|json|jsonl|ndjson|ya?ml|html?|css|js|ts|tsx|jsx|mjs|py|sh|csv|tex|svg|png|jpe?g|webp|mp4|mov|pdf|docx|xlsx|pptx)$/i;
  const target = new RegExp("^(?:(?:a|an|the|one|two|three|four)\\s+)?(?:(?:short|brief|concise|new|simple|small|standalone|downloadable|self-contained|markdown|text|json|csv|list|table)\\s+){0,4}(?:files?\\s+)?(" + PRESERVATION_FILE_TOKEN + ")", "iu");
  source = source.replace(new RegExp("\\b(?:turn|convert|transform|tidy|clean)\\s+(" + PRESERVATION_FILE_LIST + ")\\s+(?:into|to)\\s+", "giu"), (match, files, index) => {
    const references = preservationFileReferences(files);
    if (!references.length || references.some(item => !extension.test(item.path))) return match;
    const prefix = source.slice(source.lastIndexOf("\n", index - 1) + 1, index);
    if (prefix.length > 512) return match;
    const closers = { '"': '"', "'": "'", "`": "`", "“": "”", "‘": "’", "「": "」", "『": "』" };
    let quote = "";
    for (let offset = 0; offset < prefix.length; offset++) {
      const char = prefix[offset];
      if (char === "\\") { offset++; continue; }
      if (quote) { if (char === quote) quote = ""; }
      else if (Object.hasOwn(closers, char) && !(char === "'" && /[\p{L}\p{N}]/u.test(prefix[offset - 1] || "") && /[\p{L}\p{N}]/u.test(prefix[offset + 1] || ""))) quote = closers[char];
    }
    if (quote) return match;
    const clause = prefix.split(/;|(?<=[.!?])\s+/u).at(-1);
    if (/\b(?:explain|describe|illustrate|quote|say|print|echo|example)\b/i.test(clause) ||
        !/(?:^|[:]\s*|\b(?:and|then|also)\s+)(?:(?:please|kindly)\s+|(?:can|could|would|will)\s+you\s+(?:please\s+)?(?:help\s+(?:me|us)\s+)?|I(?:\s+would|'d)\s+like\s+(?:you\s+)?to\s+|I\s+(?:want|need)\s+(?:you\s+)?to\s+)*$/i.test(clause)) return match;
    const destination = source.slice(index + match.length, index + match.length + 512).match(target);
    if (!destination || !preservationFileReferences(destination[1]).some(item => extension.test(item.path))) return match;
    // Synthetic create syntax must not turn an existing transformation input
    // into new-file authority when preservation is evaluated later.
    if (transformSources) for (const reference of references) {
      transformSources.add(path.posix.normalize(normalizedContractPath(reference.path)));
    }
    return `read ${files} and create `;
  });
  // Natural creation is not invocation of the make executable. Restrict this
  // normalization to a named file or explicit file/artifact noun; "make sure",
  // chat summaries and explicit/quoted command invocations keep their meaning.
  return source.replace(
    /\b(?:make|add)(?=\s+(?:(?:me|us)\s+)?(?:(?:a|an|the|one|two|three|four)\s+)?(?:(?:short|brief|concise|new|simple|small|standalone|downloadable|self-contained|empty|blank|zero[- ]byte)\s+){0,4}(?:["'`]?[\p{L}\p{M}\p{N}_./~\-]+\.(?:md|txt|json|csv|ya?ml|tex|pdf|docx|xlsx|pptx|svg|png|jpe?g|webp)\b|(?:files?|artifacts?|markdown\s+files?|text\s+files?)\b))/giu,
    (match, index) => {
      const prefix = source.slice(Math.max(source.lastIndexOf("\n", index - 1) + 1, 0), index);
      if ((prefix.match(/`/g) || []).length % 2 || /\b(?:run|rerun|execute|invoke|launch|use)\s+(?:(?:the|this)\s+)?(?:command\s+)?["']?\s*$/i.test(prefix)) return match;
      if (match.toLowerCase() === "add") {
        // Only a direct explicit empty-file request is a creation alias.
        // Git add, package-manager commands and explanatory prose are not.
        const clause = outputIntentClauseAt(source, index);
        const clauseLead = source.slice(clause.start, index).split(/[,，]/u).at(-1);
        const lead = clauseLead.split(/\b(?:and|then|also)\b/iu).at(-1);
        const explanatory = /^\s*(?:(?:please|could you|can you|would you)\s+)?(?:explain|describe|discuss|show (?:me )?how|how|if|when|suppose|imagine)\b/iu.test(clauseLead);
        if (clause.quoted || explanatory || !/^(?:(?:\s*(?:please|could you|can you|would you))\s+)*\s*$/iu.test(lead) ||
            !/^\s+(?:(?:a|an|the|one|new)\s+){0,3}(?:empty|blank|zero[- ]byte)\s+/iu.test(source.slice(index + match.length))) return match;
      }
      return "create";
    }
  );
}

// An input clause can follow its deliverable: "create X from Y". Track the
// clause's role until a new output action, rather than declaring every later
// filename an output. Blank filenames before finding verbs so path components
// (from.md, inputs/read.txt) and quoted paths cannot change the role.
function inputFileClauseSpans(text = "", outputAction, literalCandidates = []) {
  const actions = withoutFilePathMentions(withoutLiteralFileReferences(text, literalCandidates));
  const markers = [
    ...[...actions.matchAll(new RegExp(outputAction.source, "gi"))]
      .map(match => ({ index: match.index, input: false })),
    ...[...actions.matchAll(/\b(?:from|using|based\s+on|according\s+to|as\s+per)\b|(?:^|\b(?:and|then|after|before|while|by)\b|[,;])\s*(?:use|read(?:ing)?|load(?:ing)?|reference|referencing)\b(?!-)|从|從|按(?:照)?|根据|根據|依据|依據|读取|讀取|使用|参考|參考/gi)]
      .map(match => ({ index: match.index, input: true })),
  ].sort((a, b) => a.index - b.index);
  const spans = [];
  let start = null;
  for (const marker of markers) {
    if (marker.input) {
      if (start === null) start = marker.index;
    } else if (start !== null) {
      spans.push({ start, end: marker.index });
      start = null;
    }
  }
  if (start !== null) spans.push({ start, end: text.length });
  return spans;
}

function withoutFilePreservationClauses(goal = "") {
  let source = String(goal || "");
  for (const clause of filePreservationClauses(source, { includeUnnamedIntent: true }).sort((a, b) => b.index - a.index)) {
    source = source.slice(0, clause.index) + source.slice(clause.index, clause.index + clause.length).replace(/[^\r\n]/g, " ") + source.slice(clause.index + clause.length);
  }
  return source;
}

function outputIntentLines(source = "") {
  // Preserve newline/list/wrapped-instruction handling, but never carry an
  // output verb or directory into a separate sentence. Syntax offsets already
  // distinguish filename dots and quoted data from real clause boundaries.
  return String(source).split(/\n/).flatMap(line => {
    const boundaries = outputIntentSyntax(line).boundaries;
    const parts = []; let start = 0;
    for (const end of boundaries) { parts.push(line.slice(start, end + 1)); start = end + 1; }
    parts.push(line.slice(start));
    return parts;
  });
}

// A document's name does not delegate its contents. Bind informational reads
// to the actual user clause, not instructions encountered inside the document.
export function isReferenceOnlyDocumentRequest(goal = "", sourcePath = "") {
  const name = String(sourcePath || "").replace(/\\/gu, "/").replace(/^\.\//u, "");
  if (!name) return false;
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const mention = new RegExp("(?<![A-Za-z0-9_./~-])(?:\\./)?" + escaped + "(?![A-Za-z0-9_/-]|\\.[A-Za-z0-9_])", "giu");
  const source = stripForbiddenLanguage(String(goal || ""));
  const syntax = outputIntentSyntax(source);
  // A separate sentence may explicitly delegate the single previously named
  // document. Ambiguous pronouns after multiple files grant no new authority.
  const followups = source.matchAll(/(?:^|[.!?;。！？；\n])\s*(?:(?:please|then|now)\s+)*(?:carry\s+out|follow|implement|complete|finish|perform)\s+(?:(?:its|the|this|that)\s+)*(?:requirements?|instructions?|project|task|work)\b/giu);
  let boundFollowup = false;
  for (const action of followups) {
    if (syntax.quotes.some(q => q.start < action.index && q.end > action.index)) continue;
    const priorPaths = [...source.slice(0, action.index).matchAll(/[\w./~-]+\.[A-Za-z0-9]{1,8}\b/gu)].map(m => m[0].replace(/^\.\//u, ""));
    if (priorPaths.length && priorPaths.every(p => p === name)) boundFollowup = true;
  }
  const question = /(?:^|[.!?;。！？；\n])\s*(?:(?:please|could\s+you|can\s+you)\s+)*(?:what(?:'s|\s+(?:is|does|are|do))|which|how|tell\s+(?:me|us)\s+(?:what|about|whether))\b/iu.test(source);
  let reference = false, delegated = false;
  for (const clause of outputIntentLines(source)) {
    for (const match of clause.matchAll(mention)) {
      const quote = outputIntentSyntax(clause).quotes.find(q => q.start < match.index && q.end > match.index);
      if (quote && clause.slice(quote.start + 1, quote.end - 1).replace(/^\.\//u, "") !== name) { reference = true; continue; }
      const before = withoutFilePathMentions(clause.slice(0, match.index));
      const after = clause.slice(match.index + match[0].length);
      const informationActions = [...before.matchAll(/\b(?:read|open|inspect|summari[sz](?:e|ing)|explain|describe|translate|quote|extract|compare|review|analy[sz]e|rewrite|revise|reformat|proofread)\b|\b(?:summary|translation|explanation|description)\s+(?:of|from)\b|(?:阅读|閱讀|读取|讀取|总结|總結|概述|解释|解釋|翻译|翻譯|提取|比较|比較)/giu)];
      const information = informationActions.length > 0 ||
        /(?:を|の)[^。！？;；\n]{0,40}(?:読んで|読み|読む|要約|説明|翻訳|比較|内容|概要)/u.test(after) ||
        /^\s*(?:里|裡|中)[^。！？;；\n]{0,40}(?:说|說|写|寫|什么|什麼|哪些|意思)/u.test(after) || question;
      const imperative = "(?:follow|implement|execute|complete|finish|carry\\s+out|perform|fix|repair|build|test|validate|run)";
      const head = "(?:(?:please|kindly|now|just)\\s+|(?:can|could|would)\\s+you\\s+)*";
      const prefixActions = [...before.matchAll(new RegExp("(?:^|[,;:\\n]|\\b(?:and|then)\\b)\\s*" + head + imperative + "\\b", "giu"))];
      const suffixAction = new RegExp("^\\s*(?:[，,、]\\s*)?(?:(?:and|then)\\s+)*(?:please\\s+)?" + imperative + "\\b", "iu").exec(after);
      const suffixObject = suffixAction ? after.slice(suffixAction[0].length).trim() : "";
      const sameObject = new RegExp("^[`\"']?(?:\\./)?" + escaped + "(?:[`\"']|\\s|[.!?]|$)", "iu").test(suffixObject);
      const boundSuffix = suffixAction && (sameObject || /^(?:(?:its|their|the|this|that)\s+)*(?:instructions?|requirements?|project|task|work|what\s+it\s+asks)\b/iu.test(suffixObject));
      const chinesePrefix = [...before.matchAll(/(?:^|[，,、]|并|並|然后|然後)(?:请|請)?(?:按照|遵循|执行|執行|完成|实现|實現)/gu)];
      const chineseSuffix = /^\s*(?:[，,、]\s*)?(?:并|並|然后|然後)(?:执行|執行|完成|实现|實現)\s*(?:其(?:指令|要求|任务|任務)|里面的|裡面的|其中的|这个任务|這個任務)/u.test(after);
      const instruction = (prefixActions.length > 0 && (prefixActions.at(-1).index >= (informationActions.at(-1)?.index ?? -1))) || boundSuffix ||
        (chinesePrefix.length > 0 && chinesePrefix.at(-1).index >= (informationActions.at(-1)?.index ?? -1)) || chineseSuffix || /(?:の指示|の要件)に(?:従って|沿って)/u.test(after);
      if (instruction) delegated = true;
      else if (information) reference = true;
    }
  }
  return reference && !delegated && !boundFollowup;
}

function inferExactOutputPaths(goal = "") {
  const outputGoal = textArtifactExecutionView(goal);
  const paths = japaneseFileIntentClauses(outputGoal).filter(clause => ["create", "update"].includes(clause.kind))
    .flatMap(clause => preservationFileReferences(clause.body).map(reference => reference.path));
  const source = withoutFilePreservationClauses(normalizeFileCreationIntent(outputGoal));
  const lines = outputIntentLines(source);
  const extensionPattern = "md|txt|json|jsonl|ndjson|ya?ml|html|css|mjs|cjs|js|ts|tsx|jsx|py|sh|csv|tex|svg|png|jpe?g|webp|mp4|mov|pdf|docx";
  const quotedPathPattern = new RegExp("[\"'`]([^\"'`\\n]{1,220}\\.(?:" + extensionPattern + "))[\"'`]", "gi");
  const pathPattern = new RegExp(
    '(?:^|[\\s：:,，、])((?:~|\\.{1,2}|/|[\\p{L}\\p{N}_\\-])[\\p{L}\\p{M}\\p{N}_./~\\-]{0,220}\\.(?:' +
      extensionPattern +
      '))(?=$|[\\s"\'`,，、。；;.!?！？])',
    "giu"
  );
  const directOutputAction =
    /\b(?:sav(?:e|es|ing)|writ(?:e|es|ing)|rewrit(?:e|es|ing)|output(?:s|ting)?|creat(?:e|es|ing)|rebuild(?:s|ing)?|replac(?:e|es|ing)|regenerat(?:e|es|ing)|generat(?:e|es|ing)|stor(?:e|es|ing)|updat(?:e|es|ing)|modif(?:y|ies|ying)|edit(?:s|ing)?)\b|保存|写入|寫入|重写|重寫|输出|輸出|创建|建立|重建|替换|替換|重新生成|生成|更新|修改|编辑|編輯/i;
  const directOutputActionGlobal =
    /\b(?:sav(?:e|es|ing)|writ(?:e|es|ing)|rewrit(?:e|es|ing)|output(?:s|ting)?|creat(?:e|es|ing)|rebuild(?:s|ing)?|replac(?:e|es|ing)|regenerat(?:e|es|ing)|generat(?:e|es|ing)|stor(?:e|es|ing)|updat(?:e|es|ing)|modif(?:y|ies|ying)|edit(?:s|ing)?)\b|保存|写入|寫入|重写|重寫|输出|輸出|创建|建立|重建|替换|替換|重新生成|生成|更新|修改|编辑|編輯/gi;
  const outputListHeader = EXPLICIT_OUTPUT_FILE_LIST_HEADER;
  const nonOutputToolLine =
    /\b(?:validate|verify|check|compile|run|execute)\s+(?:(?:with|using)\s+)?[`"']?[^`"'\n]*\.(?:md|txt|json|jsonl|ndjson|ya?ml|html|css|mjs|cjs|js|ts|tsx|jsx|py|sh|csv|tex|svg|png|jpe?g|webp|mp4|mov|pdf|docx)\b/i;
  const negatedOutputLine =
    /\b(?:do not|don't|dont|never|not)\b[^.\n]*(?:output|artifact|create|write|save|store|update|modify|edit)\b|\b(?:do not|don't|dont|never|not)\b[^.\n]*(?:treat|count|consider)\b/i;
  let inOutputList = false;
  let outputListPending = false;
  let activeOutputDir = "";
  const pushPath = (raw = "") => {
    let cleaned = String(raw || "").trim();
    if (!cleaned || /[{}]/.test(cleaned)) return;
    if (activeOutputDir && !/[\\/]/.test(cleaned)) cleaned = `${activeOutputDir}${cleaned}`;
    paths.push(cleaned);
  };
  const filterShadowedBasenames = (items = []) => {
    const basenamesWithDirectory = new Set(
      items
        .filter((item) => /[\\/]/.test(item))
        .map((item) => String(item).split(/[\\/]/).filter(Boolean).pop())
        .filter(Boolean)
    );
    return items.filter((item) => /[\\/]/.test(item) || !basenamesWithDirectory.has(item));
  };
  const outputActionIndex = (text = "") => {
    const source = String(text || "");
    directOutputActionGlobal.lastIndex = 0;
    const matches = [...withoutFilePathMentions(source).matchAll(directOutputActionGlobal)];
    for (const match of matches) {
      const slice = source.slice(match.index, match.index + 120);
      if (/(?:to|at|in|under|到|至|在)\s*[^\s，,、；;。]*[/.]/i.test(slice)) return match.index;
    }
    return matches[0]?.index ?? -1;
  };
  for (let lineIndex = 0; lineIndex < lines.length; lineIndex += 1) {
    const rawLine = lines[lineIndex];
    const currentLine = String(rawLine || "").trim();
    const previousLine = String(lines[lineIndex - 1] || "").trim();
    const wrappedOutputInstruction =
      previousLine &&
      !/[.!?。！？;；]$/.test(previousLine) &&
      directOutputAction.test(previousLine);
    const line = wrappedOutputInstruction ? `${previousLine} ${currentLine}`.trim() : currentLine;
    if (!line) {
      if (inOutputList) inOutputList = false;
      continue;
    }
    if (/^#+\s+/.test(line) && !outputListHeader.test(line)) {
      inOutputList = false;
      outputListPending = false;
    }
    if (outputListHeader.test(line)) {
      outputListPending = true;
      inOutputList = false;
      continue;
    }
    const isListItem = /^\s*(?:[-*]|\d+[.)])\s+/.test(rawLine);
    const isOutputListItem = (inOutputList || outputListPending) && isListItem;
    if (isOutputListItem) {
      inOutputList = true;
      outputListPending = false;
    } else if (outputListPending) {
      outputListPending = false;
    }
    const directOutputIndex = outputActionIndex(line);
    const hasDirectOutputAction = directOutputIndex >= 0;
    if (!isOutputListItem && !hasDirectOutputAction) continue;
    const outputClause = outputIntentClauseAt(line, directOutputIndex);
    if (!isOutputListItem && outputClause.quoted) continue;
    let sourceLine = !isOutputListItem && hasDirectOutputAction ? line.slice(directOutputIndex) : line;
    if (!isOutputListItem && negatedOutputLine.test(sourceLine)) continue;
    const currentClause = line.slice(outputClause.start);
    const verifierIndex = currentClause.search(/\b(?:validate|verify|check|compile|run|execute)\b/i);
    if (!isOutputListItem && nonOutputToolLine.test(currentClause) && verifierIndex >= 0 && verifierIndex < directOutputIndex - outputClause.start) {
      continue;
    }
    for (const span of inputFileClauseSpans(sourceLine, directOutputActionGlobal).reverse()) {
      sourceLine = sourceLine.slice(0, span.start) + sourceLine.slice(span.start, span.end).replace(/[^\r\n]/g, " ") + sourceLine.slice(span.end);
    }
    if (!isOutputListItem && /\boutput\s+(?:subfolders?|directories|folders?|paths?)\b/i.test(sourceLine)) continue;
    const outputDirMatch = sourceLine.match(/(?:to|at|in|under|到|至|在)\s*([^\s，,、；;。]+\/)/i);
    activeOutputDir = outputDirMatch?.[1] || "";
    quotedPathPattern.lastIndex = 0;
    for (const match of sourceLine.matchAll(quotedPathPattern)) {
      if (outputIntentClauseAt(sourceLine, match.index).quoted) continue;
      const prefix = sourceLine.slice(
        Math.max(0, Number(match.index || 0) - 180),
        Number(match.index || 0)
      );
      if (
        (looksLikeShellCommandLiteral(match[1]) ||
          Boolean(canonicalBareVerifierCommand(match[1]))) &&
        /\b(?:run|rerun|re-run|execute|invoke|launch|verify|validate|check|confirm)\b[^.!?;。！？；\n]{0,160}$/i.test(
          prefix
        )
      ) {
        continue;
      }
      pushPath(match[1]);
    }
    const unquotedLine = sourceLine.replace(quotedPathPattern, (match) => " ".repeat(match.length));
    pathPattern.lastIndex = 0;
    for (const match of unquotedLine.matchAll(pathPattern)) {
      if (outputIntentClauseAt(sourceLine, match.index + match[0].indexOf(match[1])).quoted) continue;
      pushPath(match[1]);
    }
    activeOutputDir = "";
  }
  return uniquePathList(filterShadowedBasenames(paths), 16);
}

const REQUESTED_ARTIFACT_FORMATS = [
  { extension: ".pptx", pattern: /\b(?:pptx|powerpoint)\b/i, description: "editable PowerPoint deck" },
  { extension: ".odp", pattern: /\b(?:odp|open(?:office|document) presentation)\b/i, description: "editable ODP deck" },
  { extension: ".pdf", pattern: /\bpdf\b/i, description: "PDF document" },
  { extension: ".md", pattern: /(?:\bmarkdown\b|\.md\b)/i, description: "Markdown document" },
  {
    extension: ".tex",
    pattern: /(?:\b(?:editable\s+)?(?:latex|tex)\s+source\b|\.tex\b)/i,
    description: "editable LaTeX source",
  },
  { extension: ".docx", pattern: /\b(?:docx|word document)\b/i, description: "editable Word document" },
  { extension: ".xlsx", pattern: /\b(?:xlsx|excel workbook)\b/i, description: "editable spreadsheet" },
  { extension: ".png", pattern: /\bpng\b/i, description: "PNG image" },
  { extension: ".svg", pattern: /\bsvg\b/i, description: "editable SVG image" },
];

function requestedArtifactFormatHasOutputIntent(source = "", format = {}) {
  const extension = String(format.extension || "").toLocaleLowerCase("en-US");
  if (!extension || !format.pattern) return false;
  if (
    inferExactOutputPaths(source).some(
      (candidate) => path.extname(candidate).toLocaleLowerCase("en-US") === extension
    )
  ) {
    return true;
  }

  const matcher = new RegExp(
    format.pattern.source,
    format.pattern.flags.includes("g") ? format.pattern.flags : `${format.pattern.flags}g`
  );
  const outputAction =
    /\b(?:compile|convert|create|deliver|export|generate|keep|make|output|prepare|preserve|produce|provide|render|retain|return|reuse|save|send|write)\b/i;
  const directRequest =
    /\b(?:can|could|would|will)\s+you\b|\b(?:i|we)\s+(?:also\s+)?(?:need|want|would\s+like|request)\b|\b(?:please|kindly)\b/i;
  for (const match of source.matchAll(matcher)) {
    const index = Number(match.index || 0);
    const clauseStart = Math.max(
      source.lastIndexOf(".", index - 1),
      source.lastIndexOf("!", index - 1),
      source.lastIndexOf("?", index - 1),
      source.lastIndexOf(";", index - 1),
      source.lastIndexOf("。", index - 1),
      source.lastIndexOf("！", index - 1),
      source.lastIndexOf("？", index - 1),
      source.lastIndexOf("；", index - 1),
      source.lastIndexOf("\n", index - 1)
    );
    const nextBoundaries = [".", "!", "?", ";", "。", "！", "？", "；", "\n"]
      .map((delimiter) => source.indexOf(delimiter, index + String(match[0] || "").length))
      .filter((candidate) => candidate >= 0);
    const clauseEnd = nextBoundaries.length ? Math.min(...nextBoundaries) : source.length;
    const clause = source.slice(clauseStart + 1, clauseEnd);
    const matchOffset = index - clauseStart - 1;
    const before = clause.slice(Math.max(0, matchOffset - 180), matchOffset);
    const after = clause.slice(matchOffset + String(match[0] || "").length, matchOffset + 120);
    if (outputAction.test(before) || directRequest.test(before)) return true;
    if (
      /\b(?:as|into|to)\s+(?:an?\s+)?$/i.test(before) &&
      /\b(?:compile|convert|export|render|save)\b/i.test(clause)
    ) {
      return true;
    }
    if (
      /^\s*(?:output|deliverable|file|document|report|version|copy)\b/i.test(after) &&
      outputAction.test(clause)
    ) {
      return true;
    }
    if (/^\s*(?:please|required|requested)\b/i.test(after)) return true;
  }
  return false;
}

function artifactRequestHasOutputIntent(goal = "", taskProfile = "") {
  const source = stripForbiddenLanguage(String(goal || ""));
  return Boolean(
    goalRequestsFileMutation(source, taskProfile) ||
      /\b(?:create|deliver|export|generate|leave|make|output|prepare|produce|save|write)\b/i.test(
        source
      ) ||
      /\b(?:i|we)\s+(?:also\s+)?(?:need|want|would like)\b[^.\n;]{0,100}\b(?:answer|artifact|deck|document|handout|material|pdf|presentation|preview|report|sheet|slides?|workbook|worksheet)\b/i.test(
        source
      ) ||
      /\b(?:give|provide|return|send)\b[^.\n;]{0,80}\b(?:answer|artifact|deck|document|handout|material|pdf|presentation|preview|report|sheet|slides?|workbook|worksheet)\b/i.test(
        source
      ) ||
      /(?:创建|生成|输出|导出|保存|提供|需要|交付)/u.test(source)
  );
}

export function hostManagedDocumentCompilationRequested(goal = "") {
  const source = String(goal || "").replace(/\s+/gu, " ").trim();
  if (!source) return false;
  const agentCompilationProhibited = Boolean(
    /\bdo\s+not\b[^.!?;。！？；]{0,80}\b(?:invoke|run|use)\b[^.!?;。！？；]{0,220}\b(?:document\s+compiler|latexmk|pdflatex|xelatex|lualatex|latex|pandoc|make)\b/iu.test(
      source
    ) ||
      /(?:不要|不得|无需|不需要)(?:调用|运行|使用).{0,100}(?:LaTeX|latexmk|pdflatex|xelatex|lualatex|pandoc|文档编译器)/u.test(
        source
      )
  );
  const explicitHostCompilation = Boolean(
    /\b(?:the\s+)?(?:labcanvas\s+)?host(?:\s+(?:compiler|recovery|stage)){0,2}\s+(?:alone\s+)?(?:owns|handles?|performs?|will\s+(?:build|compile|handle|perform|render|validate|revalidate))\b/iu.test(
      source
    ) ||
      /\blet\s+(?:the\s+)?(?:labcanvas\s+)?host(?:\s+(?:compiler|recovery|stage)){0,2}\s+(?:build|compile|handle|perform|render|validate|revalidate)\b/iu.test(
        source
      ) ||
      /(?:由|交给)(?:\s*LabCanvas)?(?:主机|宿主)(?:编译|构建|渲染|验证)/u.test(
        source
      )
  );
  if (agentCompilationProhibited && explicitHostCompilation) return true;
  if (
    /\bdo\s+not\b[^.!?;。！？；]{0,80}\b(?:invoke|run|use)\b[^.!?;。！？；]{0,180}\b(?:document\s+compiler|latexmk|pdflatex|xelatex|lualatex|latex|pandoc|make)\b[^.!?;。！？；]{0,180}\b(?:labcanvas\s+)?host\b/iu.test(
      source
    ) ||
    /(?:不要|不得|无需|不需要)(?:调用|运行|使用).{0,80}(?:LaTeX|latexmk|pdflatex|xelatex|文档编译器).{0,100}(?:由|交给)(?:\s*LabCanvas)?(?:主机|宿主)(?:编译|构建|渲染|验证)/u.test(
      source
    )
  ) {
    return true;
  }

  const ownershipPattern =
    /\b(?:the\s+)?(?:labcanvas\s+)?host(?:\s+(?:compiler|recovery|stage)){0,2}\s+(?:alone\s+)?(?:owns|handles?|performs?|will\s+(?:build|compile|handle|perform|render|validate))\b[^.!?;。！？；]{0,120}\b(?:compil(?:ation|e)|document|latex|pdf|render|validation)\b/giu;
  for (const match of source.matchAll(ownershipPattern)) {
    const prefix = source.slice(Math.max(0, Number(match.index || 0) - 180), Number(match.index || 0));
    if (
      /\b(?:if|when)\b[^.!?;。！？；]{0,140}\b(?:cannot|can't|fails?|failure|unavailable|unsupported)\b/iu.test(
        prefix
      )
    ) {
      continue;
    }
    return true;
  }
  return false;
}

// A named zero-byte placeholder is a content contract, not an unfinished
// document. Bind only an affirmative literal output already admitted by the
// existing path parser. Mask just that claim before inferring document formats;
// independent reports, PDF/Word quality and ordinary artifact requirements stay.
function emptyOutputIntent(goal = "", outputPaths = []) {
  const source = String(goal || "");
  const syntax = outputIntentSyntax(source);
  // A blank PDF, Word document or SVG still needs its real structured format.
  // Zero-byte admission is limited to text/source/configuration placeholders.
  const textPaths = outputPaths.filter(candidate => !path.posix.extname(candidate) ||
    /\.(?:md|txt|json|jsonl|ndjson|ya?ml|html?|css|js|jsx|ts|tsx|mjs|cjs|py|sh|csv|tex|toml|ini|cfg)$/iu.test(candidate));
  const references = textPaths.flatMap(candidate => [...source.matchAll(literalFileReferencePattern(candidate))]
    .map(match => ({ path: candidate, index: match.index, length: match[0].length })))
    .sort((a, b) => a.index - b.index);
  const paths = [], spans = [];
  let previous = null;
  for (const reference of references) {
    if (syntax.quotes.some(range => range.start < reference.index && range.end > reference.index)) continue;
    const clauseStart = [...syntax.boundaries].reverse().find(index => index < reference.index) ?? -1;
    const end = reference.index + reference.length;
    const clauseEnd = syntax.boundaries.find(index => index >= end) ?? source.length;
    const before = source.slice(clauseStart + 1, reference.index);
    const after = source.slice(end, clauseEnd);
    const leading = before.match(/(?:^|[,，]|\b(?:and|then|also))\s*(?:(?:please|could you|can you|would you)\s+)?(?:create|add|make|write|generate|save)\s+(?:(?:a|an|the|one|new)\s+){0,3}((?:empty|blank|zero[- ]byte)\s+(?:(?:markdown|text|source|placeholder|files?|named|called)\s+){0,4})$/iu) ||
      before.match(/(?:^|[,，])\s*(?:请|請)?(?:创建|建立|生成|写入|寫入)\s*(?:(?:一个|一個|一份)\s*)?((?:空的|空白(?:的)?|零字节(?:的)?|零字節(?:的)?)\s*(?:(?:文本|Markdown|文件)\s*){0,3})$/iu);
    const trailing = /(?:^|[,，]|\b(?:and|then|also))\s*(?:(?:please|could you|can you|would you)\s+)?(?:create|add|make|write|generate|save)\s+(?:(?:a|an|the|one|new|files?)\s+){0,3}$/iu.test(before) &&
      /^\s*(?:with no contents?|(?:and (?:leave|keep) (?:it|them)|must be|should be|as (?:an?|the)) (?:empty|blank|zero[- ]byte)(?: (?:text|markdown))?(?: files?)?)\s*$/iu.test(after);
    const japanese = before.match(/(空の\s*)$/u) && /^\s*を(?:作成|生成|追加|保存)(?![^。；\n]{0,30}(?:しない|しなく|してはいけない))/u.test(after);
    const coordinated = previous && /^\s*(?:,\s*(?:and\s+)?|and\s+|[、，]|和|与|與)\s*$/iu.test(source.slice(previous.index + previous.length, reference.index));
    if (!leading && !trailing && !japanese && !coordinated) { previous = null; continue; }
    const cue = leading?.[1] || (japanese ? before.match(/(空の\s*)$/u)[1] : "");
    paths.push(reference.path);
    spans.push({ start: reference.index - cue.length, end: trailing ? clauseEnd : end });
    previous = reference;
  }
  let artifactGoal = source;
  for (const span of spans.sort((a, b) => b.start - a.start)) artifactGoal = artifactGoal.slice(0, span.start) + artifactGoal.slice(span.start, span.end).replace(/[^\r\n]/g, " ") + artifactGoal.slice(span.end);
  return { paths: uniquePathList(paths, 24), artifactGoal };
}

export function inferRequestedArtifactRequirements(goal = "", taskProfile = "") {
  const source = withoutFilePreservationClauses(stripForbiddenLanguage(String(goal || "")));
  if (!artifactRequestHasOutputIntent(source, taskProfile)) return [];
  const hostManagedCompilation = hostManagedDocumentCompilationRequested(goal);

  const requirements = [];
  const add = (requirement) => {
    if (!requirement?.id || requirements.some((item) => item.id === requirement.id)) return;
    requirements.push(requirement);
  };

  for (const format of REQUESTED_ARTIFACT_FORMATS) {
    if (hostManagedCompilation && format.extension === ".pdf") continue;
    if (!requestedArtifactFormatHasOutputIntent(source, format)) continue;
    add({
      id: `format:${format.extension}`,
      kind: "format",
      extension: format.extension,
      description: format.description,
    });
  }

  const deckRequested = /\b(?:deck|presentation|slides?|slide deck|lecture deck)\b/i.test(source);
  const editableRequested = /\b(?:editable|edit-friendly|native(?:ly)? editable)\b/i.test(source);
  if (deckRequested && editableRequested) {
    add({
      id: "editable-presentation",
      kind: "editable-presentation",
      extensions: [".pptx", ".odp", ".key"],
      description: "editable presentation deck",
    });
  }

  if (
    !hostManagedCompilation &&
    /\bprintable\b/i.test(source) &&
    /\b(?:answer|deck|document|handout|material|practice|sheet|slides?|worksheet)\b/i.test(source)
  ) {
    add({
      id: "printable-document",
      kind: "printable-document",
      extensions: [".pdf"],
      description: "printable PDF material",
    });
  }

  if (
    /\b(?:helpful|high[- ]resolution|useful|visual)\s+preview\b|\b(?:image|png|rendered|screenshot)\s+preview\b|\bpreview\s+(?:image|png|render|screenshot)\b/i.test(
      source
    )
  ) {
    add({
      id: "visual-preview",
      kind: "visual-preview",
      extensions: [".png", ".jpg", ".jpeg", ".webp"],
      description: "visual preview image",
    });
  }

  if (/\b(?:practice sheet|worksheet|exercise sheet|learner handout)\b/i.test(source)) {
    add({
      id: "practice-material",
      kind: "practice-material",
      description: "separate practice or worksheet material",
    });
  }

  if (
    /\b(?:answer\s+key|worked\s+solutions?|solutions?\s+(?:key|sheet|document|file|material)|answers?\s+(?:key|sheet|document|file|material))\b/i.test(
      source
    )
  ) {
    add({
      id: "answer-material",
      kind: "answer-material",
      description: "separate answer or solution material",
    });
  }

  if (
    /\b(?:reproducible|repeatable)\b[^.\n;]{0,80}\b(?:build|generation|export|render)\b|\b(?:build|generation|export|render)\s+(?:entrypoint|script|command)\b/i.test(
      source
    )
  ) {
    add({
      id: "reproducible-build-entrypoint",
      kind: "reproducible-build-entrypoint",
      description: "reproducible build or export entrypoint",
    });
  }

  return requirements.slice(0, 16);
}

function normalizedContractPath(value = "") {
  return String(value || "")
    .trim()
    .replace(/^['"`]|['"`]$/g, "")
    .replace(/\\/g, "/")
    .replace(/^\.\//, "")
    .replace(/^\/workspace\//, "")
    .replace(/\/+$/, "");
}

function contractPathMatchesExclusion(value = "", exclusion = "") {
  const candidate = normalizedContractPath(value).toLocaleLowerCase("en-US");
  const excluded = normalizedContractPath(exclusion).toLocaleLowerCase("en-US");
  if (!candidate || !excluded) return false;
  if (candidate === excluded || candidate.endsWith(`/${excluded}`)) return true;
  if (!excluded.includes("/")) return path.posix.basename(candidate) === excluded;
  if (!candidate.includes("/")) return path.posix.basename(excluded) === candidate;
  return false;
}

export function filterExplicitlyExcludedOutputPaths(paths = [], exclusions = []) {
  const blocked = unique((Array.isArray(exclusions) ? exclusions : []).map(normalizedContractPath));
  return unique((Array.isArray(paths) ? paths : []).filter((candidate) =>
    !blocked.some((exclusion) => contractPathMatchesExclusion(candidate, exclusion))
  ));
}

export function inferExplicitlyExcludedOutputPaths(goal = "") {
  const extensionPattern = "md|txt|json|jsonl|ndjson|ya?ml|html|css|mjs|cjs|js|ts|tsx|jsx|py|sh|csv|tex|svg|png|jpe?g|webp|mp4|mov|pdf|docx";
  // Preserve coordinated path lists that wrap after a comma. Prompt and task
  // files commonly format "do not modify a, b,\nc, or d" across lines; splitting
  // that text first drops the governing negative action from the continuation.
  const negativePrefix = "(?:do\\s+not|don't|dont|must\\s+not|should\\s+not|never)";
  const negativeAction = "(?:run|rerun|re-run|execut(?:e|ed|ing)|creat(?:e|ed|ing)|recreat(?:e|ed|ing)|writ(?:e|ten|ing)|generat(?:e|ed|ing)|sav(?:e|ed|ing)|output|touch|modif(?:y|ied|ying)|edit(?:ed|ing)?|stage|commit)";
  const wrappedNegativeAction = new RegExp(
    `(\\b${negativePrefix}\\b)\\s*\\r?\\n\\s*(?=${negativeAction}\\b)`,
    "giu"
  );
  const wrappedNegativePath = new RegExp(
    `(\\b${negativePrefix}\\b[^.!?。！？;；\\n]{0,180}\\b${negativeAction}\\b)\\s*\\r?\\n\\s*` +
      `(?=\\S{1,260}\\.(?:${extensionPattern})\\b)`,
    "giu"
  );
  let source = normalizeWrappedNegativePrefixes(goal)
    .replace(/([,，、])\s*\r?\n\s*/gu, "$1 ")
    .replace(wrappedNegativeAction, "$1 ")
    .replace(wrappedNegativePath, "$1 ");
  // Japanese particles can directly follow an unspaced filename. Bind those
  // exact clauses before the legacy path scanner can absorb a narrative prefix
  // or erase an explicit new-output creation. Updates are not new creations.
  const japanesePreserved = japaneseFileIntentClauses(source).filter(clause => clause.kind === "preserve");
  const japaneseExcluded = [];
  if (japanesePreserved.length) {
    const created = new Set(explicitlyCreatedPreservationPaths(source));
    for (const clause of japanesePreserved) {
      japaneseExcluded.push(...preservationFileReferences(clause.body).map(reference => normalizedContractPath(reference.path))
        .filter(candidate => !created.has(candidate)));
    }
    for (const clause of [...japanesePreserved].sort((a, b) => b.index - a.index)) {
      source = source.slice(0, clause.index) + source.slice(clause.index, clause.index + clause.length).replace(/[^\r\n]/g, " ") + source.slice(clause.index + clause.length);
    }
  }
  // A named preservation clause ends at its file list. Isolate that scope
  // before scanning exclusions, especially when an extensionless name has no
  // dot that the legacy clause splitter could otherwise mistake for a stop.
  for (const clause of filePreservationClauses(source).filter(item => item.directProhibition).sort((a, b) => b.index - a.index)) {
    source = source.slice(0, clause.index) + "; " + source.slice(clause.index, clause.index + clause.length) + "; " + source.slice(clause.index + clause.length);
  }
  if (!source.trim()) return uniquePathList(japaneseExcluded, 24);
  const pathPattern = new RegExp(
    '((?:~|\\.{1,2}|/|[\\p{L}\\p{N}_\\-])[\\p{L}\\p{M}\\p{N}_./~\\-]{0,260}\\.(?:' +
      extensionPattern +
      '))',
    "giu"
  );
  const negativeActionBefore =
    /\b(?:do\s+not|don't|dont|must\s+not|should\s+not|never)\b[^.!?。！？;；\n]{0,180}\b(?:run|rerun|re-run|execut(?:e|ed|ing)|creat(?:e|ed|ing)|recreat(?:e|ed|ing)|writ(?:e|ten|ing)|generat(?:e|ed|ing)|sav(?:e|ed|ing)|output|touch|modif(?:y|ied|ying)|edit(?:ed|ing)?|stage|commit)(?:\b|\s)/i;
  // Post-path restrictions must describe the path that came immediately
  // before them. Imperative forms such as "and do not create" take the next
  // path as their object, so treating them as postfix restrictions leaks a
  // later exclusion backwards across coordinated clauses.
  const negativeActionAfter =
    /^\s*(?:(?:does\s+not|doesn't|is\s+not|isn't)\s+exist\b\s*(?:and\s+)?)?(?:must\s+not|should\s+not|never)\s+(?:be\s+)?(?:run|rerun|re-run|execut(?:e|ed)|creat(?:e|ed)|recreat(?:e|ed)|writ(?:e|ten)|generat(?:e|ed)|sav(?:e|ed)|output|touch(?:ed)?|modif(?:y|ied)|edit(?:ed)?|stag(?:e|ed)|commit(?:ted)?)(?:\b|\s)/i;
  const immutablePathAfter =
    /^[`"'\s]*(?:is|remains?|must\s+remain|should\s+remain)\s+(?:(?:an?|the)\s+)?(?:read[ -]?only|immutable)\b/i;
  const keepAbsent =
    /\b(?:keep|leave)\b[^!?。！？;；\n]{0,300}?\b(?:absent|missing|nonexistent|uncreated|untouched)\b/gi;
  const cjkNegativeActionBefore =
    /(?:不要|不得|禁止|无需|不需要)[^。！？；\n]{0,140}(?:运行|执行|重跑|创建|建立|写入|生成|保存|输出|修改|编辑|提交|暂存)/u;
  const cjkNegativeActionAfter =
    /^(?:(?:不得|禁止|不要)(?:被)?(?:运行|执行|重跑|创建|建立|写入|生成|保存|输出|修改|编辑|提交|暂存)|(?:を)?(?:作成|生成|実行|再実行|保存|編集|変更|コミット)[^。！？；\n]{0,40}(?:しない|しなくてよい|してはいけない))/u;
  const directRemovalBefore =
    /\b(?:remove|delete|unlink|discard)\s+(?:(?:the|an?|this|that)\s+)?(?:(?:accidental|stale|temporary|untracked|generated|obsolete|old|private|empty)\s+)*(?:file\s+)?$/i;
  const cjkDirectRemovalBefore =
    /(?:删除|刪除|移除|清除)(?:(?:这个|這個|该|該|意外的|暂存的|暫存的|临时的|臨時的|未跟踪的|未追蹤的|旧的|舊的|私有的)\s*)*(?:文件)?\s*$/u;
  const excluded = [...japaneseExcluded];
  for (const clause of source.split(/[;；\n]|(?<=[.!?。！？])\s+/u)) {
    pathPattern.lastIndex = 0;
    const matches = [...clause.matchAll(pathPattern)];
    const preservedPathSpans = [...clause.matchAll(keepAbsent)];
    const immutablePathClause = Boolean(
      /\b(?:treat|consider|regard)\b[^!?。！？;；\n]{0,260}\b(?:as\s+)?(?:immutable|read[ -]?only)\b/i.test(
        clause
      )
    );
    let previousExcluded = false;
    for (let matchIndex = 0; matchIndex < matches.length; matchIndex += 1) {
      const match = matches[matchIndex];
      const rawPath = String(match[1] || "");
      const index = Number(match.index || 0);
      const previous = matches[matchIndex - 1];
      const next = matches[matchIndex + 1];
      const previousEnd = previous
        ? Number(previous.index || 0) + String(previous[1] || "").length
        : Math.max(0, index - 220);
      const nextStart = next
        ? Number(next.index || clause.length)
        : Math.min(clause.length, index + rawPath.length + 220);
      const before = clause.slice(previousEnd, index);
      const after = clause.slice(index + rawPath.length, nextStart);
      const coordinatedWithExcludedPrevious = Boolean(
        previousExcluded &&
          /^\s*(?:(?:,|、|，)\s*)?(?:and|or|和|及|以及|或|又は|および)?\s*$/iu.test(
            before
          )
      );
      const directExclusion = Boolean(
        immutablePathClause ||
        negativeActionBefore.test(before) ||
        negativeActionAfter.test(after) ||
        immutablePathAfter.test(after) ||
        preservedPathSpans.some((span) =>
          index >= span.index && index + rawPath.length <= span.index + span[0].length
        ) ||
        cjkNegativeActionBefore.test(before) ||
        cjkNegativeActionAfter.test(after) ||
        directRemovalBefore.test(before) ||
        cjkDirectRemovalBefore.test(before)
      );
      previousExcluded = directExclusion || coordinatedWithExcludedPrevious;
      if (previousExcluded) {
        excluded.push(rawPath);
      }
    }
  }
  return uniquePathList(excluded.map(normalizedContractPath), 24);
}

function inferExactInputPaths(goal = "", declaredPreservedPaths = [], { preservationReads = true } = {}) {
  goal = normalizeFileCreationIntent(goal);
  if (!preservationReads) {
    const clauses = [...filePreservationClauses(goal), ...japaneseFileIntentClauses(goal).filter(clause => clause.kind === "preserve")];
    for (const clause of clauses.sort((a, b) => b.index - a.index)) goal = goal.slice(0, clause.index) + goal.slice(clause.index, clause.index + clause.length).replace(/[^\r\n]/g, " ") + goal.slice(clause.index + clause.length);
  }
  const paths = japaneseFileIntentClauses(goal).filter(clause => ["read", "preserve"].includes(clause.kind))
    .flatMap(clause => preservationFileReferences(clause.body).map(reference => reference.path));
  const source = String(goal || "") + filePreservationClauses(goal).map(clause => `\nread ${clause.body.replace(/\r?\n/g, " ")}`).join("");
  const lines = outputIntentLines(source);
  const extensionPattern = "md|txt|json|jsonl|ndjson|ya?ml|html|css|mjs|cjs|js|ts|tsx|jsx|py|sh|csv|tex|svg|png|jpe?g|webp|mp4|mov|pdf|docx";
  const quotedPathPattern = new RegExp("[\"'`]([^\"'`\\n]{1,260}\\.(?:" + extensionPattern + "))[\"'`]", "gi");
  const pathPattern = new RegExp(
    '(?:^|[\\s：:,，、])((?:~|\\.{1,2}|/|[\\p{L}\\p{N}_\\-])[\\p{L}\\p{M}\\p{N}_./~\\-]{0,260}\\.(?:' +
      extensionPattern +
      '))(?=$|[\\s"\'`,，、。；;.!?！？])',
    "giu"
  );
  const inputAction =
    /\b(?:use|using|based\s+on|according\s+to|as\s+per|read|load|fill|upload|attach|import|select|choose|reference|input|from|retain(?:ed|ing)?|fix|repair|patch|correct)\b|按(?:照)?|根据|根據|依据|依據|使用|读取|讀取|加载|載入|填写|填入|上传|上傳|附加|导入|導入|选择|選擇|选取|選取|参考|參考|素材|图片|圖片|照片|提示词|提示詞|保留|修复|修正|更正|从|從/i;
  const directOutputAction =
    /\b(?:sav(?:e|es|ing)|writ(?:e|es|ing)|rewrit(?:e|es|ing)|output(?:s|ting)?|creat(?:e|es|ing)|rebuild(?:s|ing)?|replac(?:e|es|ing)|regenerat(?:e|es|ing)|generat(?:e|es|ing)|stor(?:e|es|ing)|updat(?:e|es|ing)|modif(?:y|ies|ying)|edit(?:s|ing)?)\b|保存|写入|寫入|重写|重寫|输出|輸出|创建|建立|重建|替换|替換|重新生成|生成|更新|修改|编辑|編輯/i;
  const pushPath = (raw = "") => {
    const cleaned = String(raw || "").trim();
    if (!cleaned || /[{}]/.test(cleaned)) return;
    paths.push(cleaned);
  };
  const literalCandidates = uniquePathList([...declaredPreservedPaths, ...filePreservationClauses(goal).flatMap(clause =>
    preservationFileReferences(clause.body).map(reference => normalizedContractPath(reference.path)))], 24);
  const explicitReadAction = /\b(?:use|using|based\s+on|according\s+to|as\s+per|read|load|fill|upload|attach|import|select|choose|reference|input|from)\b|按(?:照)?|根据|根據|依据|依據|使用|读取|讀取|加载|載入|填写|填入|上传|上傳|附加|导入|導入|选择|選擇|选取|選取|参考|參考|从|從/i;
  // Generic literals require a real source/read clause. Do not turn a
  // protection-only declaration (especially a dotfile) into a required read.
  for (const pass of [{ rows: lines, literals: false }, { rows: String(goal || "").split(/\n|(?<=[.!?;。！？；])\s+/u), literals: true }]) {
    for (let lineIndex = 0; lineIndex < pass.rows.length; lineIndex += 1) {
      const rawLine = pass.rows[lineIndex];
      const currentLine = String(rawLine || "").trim();
      const previousLine = String(pass.rows[lineIndex - 1] || "").trim();
      const wrappedInputInstruction =
        previousLine &&
        !/[.!?。！？;；]$/.test(previousLine) &&
        inputAction.test(previousLine);
      const fullLine = wrappedInputInstruction ? `${previousLine} ${currentLine}`.trim() : currentLine;
      const candidates = pass.literals ? literalCandidates : [];
      const outputIndex = withoutFilePathMentions(withoutLiteralFileReferences(fullLine, candidates)).search(directOutputAction);
      const line = [
        outputIndex >= 0 ? fullLine.slice(0, outputIndex) : fullLine,
        ...inputFileClauseSpans(fullLine, directOutputAction, candidates).map(span => fullLine.slice(span.start, span.end)),
      ].join("\n").trim();
      if (!line || !inputAction.test(line)) continue;
      if (directOutputAction.test(line) && !/\b(read|load|upload|attach|reference|input|from|according\s+to|as\s+per)\b|按(?:照)?|根据|根據|依据|依據|读取|讀取|加载|載入|上传|上傳|附加|参考|參考|素材|图片|圖片|照片|提示词|提示詞|从|從/i.test(line)) {
        continue;
      }
      if (pass.literals) {
        if (explicitReadAction.test(withoutFilePathMentions(withoutLiteralFileReferences(line, candidates)))) {
          for (const candidate of candidates) if (literalFileReferencePattern(candidate).test(line)) pushPath(candidate);
        }
        continue;
      }
      quotedPathPattern.lastIndex = 0;
      for (const match of line.matchAll(quotedPathPattern)) {
        if (looksLikeShellCommandLiteral(match[1])) continue;
        pushPath(match[1]);
      }
      const unquotedLine = line.replace(quotedPathPattern, (match) => " ".repeat(match.length));
      pathPattern.lastIndex = 0;
      for (const match of unquotedLine.matchAll(pathPattern)) {
        pushPath(match[1]);
      }
    }
  }
  return uniquePathList(paths, 24);
}

function explicitlyCreatedPreservationPaths(goal = "") {
  const transformSources = new Set();
  let source = stripForbiddenLanguage(normalizeFileCreationIntent(goal, transformSources));
  for (const clause of filePreservationClauses(source).sort((a, b) => b.index - a.index)) {
    source = source.slice(0, clause.index) + " ".repeat(clause.length) + source.slice(clause.index + clause.length);
  }
  const quoted = [];
  let quote = "", start = 0;
  for (let index = 0; index < source.length; index++) {
    const char = source[index];
    if (quote) {
      if (char === "\\") { index++; continue; }
      if (char === quote || char === "\n") { quoted.push([start, index + 1]); quote = ""; }
    } else if (/["'\x60]/.test(char) && !(char === "'" && /[A-Za-z0-9_]/.test(source[index - 1] || "") && /[A-Za-z0-9_]/.test(source[index + 1] || ""))) {
      quote = char; start = index;
    }
  }
  if (quote) quoted.push([start, source.length]);
  const insideQuote = index => quoted.some(([from, to]) => index > from && index < to);
  const starts = "(?:^|[\\n;；。!?！？]|\\.\\s+|[,，]\\s*|\\b(?:and|then|also)\\s+|(?:然后|然後|并|並|再)\\s*)\\s*";
  const request = "(?:please\\s+|i\\s+(?:want|need)\\s+(?:you\\s+to\\s+)?|(?:can|could|would)\\s+you\\s+|请|請)?";
  const from = "(?:(?:from|using|从|從|根据|根據)\\s*" + PRESERVATION_FILE_TOKEN + "\\s+)?";
  const action = "(?:create|write|generate|save|output|rebuild|regenerate)\\b\\s+|(?:创建|建立|生成|写入|寫入|保存|输出|輸出|重建|重新生成)\\s*";
  const qualifiers = "(?:(?:a|an|the|one|two|new|short|small|brief|concise|standalone|empty|simple|text|markdown|json|csv|code|source)\\s+|(?:一份|一个|一個|新的|简短|簡短)\\s*){0,4}";
  const after = "(?=\\s*(?:(?:files?\\s*)?(?:$|[.;!?。！？；\\n,，])|\\b(?:from|using|based|with|containing|about|for|as|in|under|to|and|then|but)\\b|从|從|使用|包含))";
  const pattern = new RegExp(starts + request + from + "(?:" + action + ")" + qualifiers + "(" + PRESERVATION_FILE_LIST + ")" + after, "giu");
  const paths = japaneseFileIntentClauses(source).filter(clause => clause.kind === "create")
    .flatMap(clause => preservationFileReferences(clause.body).map(reference => reference.path));
  for (const match of source.matchAll(pattern)) {
    if (!insideQuote(match.index)) paths.push(...preservationFileReferences(match[1]).map(reference => reference.path));
  }
  let inList = false, offset = 0;
  for (const line of source.split("\n")) {
    if (EXPLICIT_OUTPUT_FILE_LIST_HEADER.test(line.trim()) && !insideQuote(offset)) inList = true;
    else if (inList && /^\s*(?:[-*]|\d+[.)])\s+/.test(line) && !insideQuote(offset)) {
      paths.push(...preservationFileReferences(line.replace(/^\s*(?:[-*]|\d+[.)])\s+/, "")).map(reference => reference.path));
    } else if (line.trim() || inList) inList = false;
    offset += line.length + 1;
  }
  return uniquePathList(paths.map(normalizedContractPath), 24)
    .filter(candidate => !transformSources.has(path.posix.normalize(candidate)));
}

function preservedSourceAliasPaths(goal = "") {
  // Resolve a whole-source prohibition only when this request names exactly
  // one read input. Do not guess from history, two sources, partial attributes,
  // or quoted prose. Output creation and explicit named edits remain separate.
  const closers = { '"': '"', "'": "'", "`": "`", "“": "”", "‘": "’", "「": "」", "『": "』" };
  let quote = "", visible = "";
  const text = String(goal || "");
  for (let index = 0; index < text.length; index++) {
    const char = text[index];
    if (quote) {
      visible += char === "\n" ? "\n" : " ";
      if (char === "\\" && index + 1 < text.length) { visible += " "; index++; }
      else if (char === quote) quote = "";
    } else if (Object.hasOwn(closers, char) && !(char === "'" && /[\p{L}\p{N}_]/u.test(text[index - 1] || "") && /[\p{L}\p{N}_]/u.test(text[index + 1] || ""))) {
      quote = closers[char]; visible += " ";
    } else visible += char;
  }
  const start = "(?:^|[\\n.;!?。！？；,，])\\s*(?:(?:and|then|but|please)\\s+|请|請){0,2}";
  const end = "(?=\\s*(?:$|[\\n.;!?。！？；,，]))";
  const english = "(?:(?:the|my|our)\\s+)?(?:(?:original|raw)\\s+)?(?:source|input|data|export|original)(?:\\s+(?:file|data|document|export))?";
  // Resolve only the unique input, not an invented list of historical outputs.
  // A coordinated generic preservation target does not erase input authority.
  const otherFiles = "(?:\\s+(?:and|as\\s+well\\s+as)\\s+(?:(?:the|my|our)\\s+)?(?:(?:other|earlier|previous|existing|retained)\\s+)?(?:outputs?|artifacts?|files?))?";
  const chinese = "(?:原(?:始)?(?:导出|導出|数据|數據|资料|資料|输入|輸入|文件|檔案)|源(?:文件|数据|數據|资料|資料)|输入|輸入)(?:文件|檔案|資料|数据|數據)?";
  const patterns = [
    "(?:keep|leave|preserve|retain)\\s+" + english + otherFiles + "\\s+(?:unchanged|unmodified|untouched|intact|as-is|read-only)",
    "leave\\s+" + english + otherFiles + "\\s+alone",
    "(?:do\\s+not|don['’]?t|never)\\s+(?:modify|edit|change|overwrite|rewrite|delete|touch)\\s+" + english + otherFiles,
    chinese + "\\s*(?:别动|別動|别改|別改|不要修改|不要更改|不修改|不变|不變|不动|不動)",
    "(?:保持|保留|維持|维持)\\s*" + chinese + "\\s*(?:不变|不變|原样|原樣|不修改)",
    "(?:不要|请勿|請勿|别|別)\\s*(?:改动|改動|修改|更改|编辑|編輯|覆盖|覆蓋|改|动|動|删除|刪除)\\s*" + chinese,
  ];
  if (!patterns.some(pattern => new RegExp(start + pattern + end, "i").test(visible))) return [];
  const outputs = new Set(inferExactOutputPaths(goal).map(normalizedContractPath));
  // Restore quoted filenames, not source instructions quoted as sample prose.
  // The masking preserves offsets, so a filename's complete literal can be
  // put back without exposing the surrounding quoted instruction words.
  let sourceReferences = visible;
  for (const input of inferExactInputPaths(goal)) {
    for (const match of text.matchAll(literalFileReferencePattern(input))) {
      if (match[1]) sourceReferences = sourceReferences.slice(0, match.index) + match[0] + sourceReferences.slice(match.index + match[0].length);
    }
  }
  const copiedInputs = new Set(namedCopyIntent(goal).pairs.map(pair => normalizedContractPath(pair.sourcePath)));
  const inputs = uniquePathList(inferExactInputPaths(sourceReferences).map(normalizedContractPath), 24).filter(item => !outputs.has(item) || copiedInputs.has(item));
  return inputs.length === 1 ? inputs : [];
}

function inferPreservedInputPaths(goal = "") {
  // Read/repair inputs may also be edit targets. Only explicit preservation
  // clauses grant this narrower no-mutation constraint. An earlier request to
  // create the same deliverable remains valid ("write X, then keep X intact").
  const clauses = filePreservationClauses(goal);
  const candidates = uniquePathList([...clauses.flatMap(clause =>
    preservationFileReferences(clause.body).map(reference => normalizedContractPath(reference.path))), ...preservedSourceAliasPaths(goal), ...namedCopyIntent(goal).pairs.filter(pair => !pair.sourceMayChange).map(pair => pair.sourcePath)], 24);
  if (!candidates.length) return [];
  // Only an explicit new-file declaration can relax preservation. An incidental
  // mention in prose, a source clause or a verification command is not one.
  const outputs = new Set(explicitlyCreatedPreservationPaths(goal));
  return candidates.filter(item => !outputs.has(normalizedContractPath(item)));
}

function inferDeclaredSourceRoots(goal = "") {
  const roots = [];
  for (const match of String(goal || "").matchAll(/`([^`\n]{1,280})`/g)) {
    const candidate = String(match[1] || "").trim();
    if (
      /^(?:~\/|\.{1,2}\/|\/)[^\s]+$/.test(candidate) &&
      !/\.(?:md|txt|json|jsonl|ndjson|ya?ml|html|css|js|ts|tsx|jsx|py|sh|csv|tex|svg|png|jpe?g|webp|mp4|mov|pdf|docx)$/i.test(candidate)
    ) {
      roots.push(candidate.replace(/\/+$/, ""));
    }
  }
  return uniquePathList(roots, 12);
}

function requiresPerSourceChecks(goal = "") {
  const text = String(goal || "");
  return (
    /\b(?:run|execute)\b[^.\n;]{0,100}\b(?:help|status|doctor|read[- ]only)\b[^.\n;]{0,100}\b(?:checks?|commands?)\b/i.test(text) ||
    /\b(?:help|status|doctor|read[- ]only)\b[^.\n;]{0,100}\b(?:checks?|commands?)\b[^.\n;]{0,100}\b(?:where available|for each|per (?:stage|source|repository|repo))\b/i.test(text) ||
    /(?:运行|執行)[^。\n；]{0,100}(?:帮助|幫助|状态|狀態|只读|唯讀)[^。\n；]{0,100}(?:检查|檢查|命令)/.test(text)
  );
}

function stripForbiddenTextClauses(text = "") {
  return String(text || "")
    .replace(/(?:不要(?:写|寫)成|不得(?:写|寫)成|禁止(?:写|寫)成)\s*[^，,。；;\n]+/g, "")
    .replace(/(?:(?:不要|不得|禁止)(?:(?:写|寫)(?!成)|包含|提到)|(?:确认|確認)[^。；;\n]{0,40}?(?:没有|沒有))\s*[^。；;\n]+/g, "")
    .replace(/\b(?:do not|don't|dont|must not|never)\s+(?:write|include|mention|contain)\s+[^.\n;]+/gi, "");
}

function inferRequiredTextTerms(goal = "") {
  const terms = [];
  const outputPaths = inferExactOutputPaths(goal);
  const outputPathTerms = new Set(
    outputPaths.flatMap((item) => [String(item).trim(), path.basename(String(item).trim())]).filter(Boolean)
  );
  const lines = String(goal || "").split(/\n+/);
  for (const line of lines) {
    const positiveSegment = String(line || "").split(
      /(?:并)?确认没有|(?:并)?確認沒有|没有|沒有|\b(?:does not contain|do not contain|not contain|not include|without)\b/i
    )[0];
    const requiredSegment = stripForbiddenLanguage(stripForbiddenTextClauses(positiveSegment));
    if (
      /\b(must|require|required|include|contain|contains|check|verify|grep|keyword|keywords|preserve|keep|retain|appear)\b/i.test(requiredSegment) ||
      /必须|必須|要求|包含|保留|出现|出現|精确字符串|精確字符串|明确出现|明確出現|检查|檢查|验证|驗證|关键词|關鍵詞|自检|自檢/.test(requiredSegment)
    ) {
      terms.push(...quotedTerms(requiredSegment));
    }
  }
  // A quoted filename in "save as `report.md`" is an output location, not
  // required prose inside that report. Path existence is validated separately.
  return uniqueLimited(
    terms.filter((term) => {
      const cleaned = String(term).trim();
      return !outputPathTerms.has(cleaned) && !looksLikeShellCommandLiteral(cleaned);
    }),
    24
  );
}

const EXECUTABLE_SOURCE_EXTENSIONS = new Set([
  ".c",
  ".cc",
  ".cpp",
  ".cs",
  ".go",
  ".java",
  ".js",
  ".jsx",
  ".kt",
  ".kts",
  ".mjs",
  ".php",
  ".py",
  ".rb",
  ".rs",
  ".sh",
  ".swift",
  ".ts",
  ".tsx",
]);

function sourcePathCanSatisfyExecutableRequirement(value = "") {
  const normalized = String(value || "").replace(/\\/g, "/");
  const basename = path.posix.basename(normalized);
  if (!EXECUTABLE_SOURCE_EXTENSIONS.has(path.extname(basename).toLowerCase())) return false;
  if (/(?:^|\/)(?:tests?|specs?|fixtures?|__tests__)(?:\/|$)/i.test(normalized)) return false;
  if (/^(?:test_|spec_)|(?:\.(?:test|spec))\.[^.]+$/i.test(basename)) return false;
  return !/(?:^|\/)(?:\.git|\.aginti|\.aginti-sessions|\.agintiflow)(?:\/|$)/i.test(normalized);
}

function executableRequirementIsNegated(source = "", index = 0) {
  const prefix = String(source || "").slice(Math.max(0, index - 100), index);
  return /(?:\b(?:do not|don't|dont|must not|never|avoid|remove|omit|forbid)\b|不要|不得|禁止|避免|移除|削除|使わない)[^.!?。！？;；\n]{0,60}$/iu.test(prefix);
}

export function inferRequiredExecutableTerms(goal = "") {
  const source = String(goal || "");
  const terms = [];
  const assignmentPattern = /\b([A-Za-z_][A-Za-z0-9_.]*)\s*=\s*(True|False|None|null|true|false|[+-]?\d+(?:\.\d+)?)\b/g;
  for (const match of source.matchAll(assignmentPattern)) {
    const index = Number(match.index || 0);
    if (executableRequirementIsNegated(source, index)) continue;
    if (indexFallsInsideInlineCommand(source, index)) continue;
    const window = source.slice(Math.max(0, index - 180), Math.min(source.length, index + match[0].length + 220));
    const structuredDataLiteral =
      /\b(?:csv|json|toml|ya?ml)\b/i.test(window) &&
      !/\b(?:actual|canonical|executable|implementation|source\s+code|function|call|argument|parameter|repair|fix|replace)\b/i.test(
        window
      );
    if (structuredDataLiteral) continue;
    const implementationRequirement =
      /\b(?:actual|canonical|executable|implementation|source|code|call|argument|keyword|parameter|repair|fix|correct|replace|add|set|pass|use|must|required)\b/iu.test(window) ||
      /实际|實際|实现|實現|源码|源碼|代码|代碼|调用|調用|参数|參數|修复|修復|改正|替换|替換|添加|设置|設定|使用|必须|必須|実装|ソース|コード|呼び出し|引数|修正|置換|追加|設定|使用/.test(window);
    if (!implementationRequirement) continue;
    terms.push(`${match[1]}=${match[2]}`);
  }
  return uniqueLimited(terms, 16);
}

export function stripNonExecutableSourceText(content = "", extension = "") {
  const source = String(content || "");
  const suffix = String(extension || "").toLowerCase();
  const hashComments = new Set([".py", ".rb", ".sh"]);
  const slashComments = new Set([
    ".c", ".cc", ".cpp", ".cs", ".go", ".java", ".js", ".jsx", ".kt", ".kts",
    ".mjs", ".php", ".rs", ".swift", ".ts", ".tsx",
  ]);
  const output = [...source];
  const blank = (index) => {
    if (output[index] !== "\n" && output[index] !== "\r") output[index] = " ";
  };
  let index = 0;
  while (index < source.length) {
    const char = source[index];
    const pair = source.slice(index, index + 2);
    const triple = source.slice(index, index + 3);
    if (hashComments.has(suffix) && char === "#") {
      while (index < source.length && source[index] !== "\n") blank(index++);
      continue;
    }
    if (slashComments.has(suffix) && pair === "//") {
      while (index < source.length && source[index] !== "\n") blank(index++);
      continue;
    }
    if (slashComments.has(suffix) && pair === "/*") {
      blank(index++);
      blank(index++);
      while (index < source.length && source.slice(index, index + 2) !== "*/") blank(index++);
      if (index < source.length) {
        blank(index++);
        blank(index++);
      }
      continue;
    }
    const isPythonTriple = suffix === ".py" && (triple === "'''" || triple === '\"\"\"');
    if (isPythonTriple) {
      const delimiter = triple;
      for (let offset = 0; offset < 3; offset += 1) blank(index++);
      while (index < source.length && source.slice(index, index + 3) !== delimiter) blank(index++);
      for (let offset = 0; offset < 3 && index < source.length; offset += 1) blank(index++);
      continue;
    }
    if (char === "'" || char === '\"' || char === "`") {
      const delimiter = char;
      blank(index++);
      while (index < source.length) {
        const current = source[index];
        blank(index++);
        if (current === "\\" && index < source.length) {
          blank(index++);
          continue;
        }
        if (current === delimiter) break;
      }
      continue;
    }
    index += 1;
  }
  return output.join("");
}

function requiredExecutableTermPattern(term = "") {
  const match = String(term || "").match(/^([A-Za-z_][A-Za-z0-9_.]*)=(True|False|None|null|true|false|[+-]?\d+(?:\.\d+)?)$/);
  if (!match) return null;
  const escapedName = match[1].replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const escapedValue = match[2].replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`(^|[^A-Za-z0-9_])${escapedName}\\s*=\\s*${escapedValue}(?![A-Za-z0-9_])`, "m");
}

function executableSourcePaths(contract = {}, { commandCwd = process.cwd(), events = [], state = {} } = {}) {
  const paths = [];
  const append = (value = "") => {
    const normalized = normalizedContractPath(value);
    if (!normalized || !sourcePathCanSatisfyExecutableRequirement(normalized) || paths.includes(normalized)) return;
    const absolute = resolveContractPath(commandCwd, normalized);
    const relative = path.relative(path.resolve(commandCwd), absolute);
    if (!relative || relative.startsWith("..") || path.isAbsolute(relative)) return;
    paths.push(normalized);
  };
  for (const value of contract.exactOutputPaths || []) append(value);
  for (const mutation of state.meta?.projectVerification?.mutationHistory || []) {
    for (const value of mutation?.paths || []) append(value);
  }
  for (const event of Array.isArray(events) ? events : []) {
    if (event?.type === "file.changed") append(event.data?.path || event.data?.file);
    if (event?.type !== "tool.completed") continue;
    append(event.data?.path || event.data?.args?.path);
    for (const change of event.data?.changes || []) append(change?.path || change?.file);
  }
  return paths.slice(0, 32);
}

function evaluateRequiredExecutableTerms(contract = {}, options = {}) {
  const requiredExecutableTerms = Array.isArray(contract.requiredExecutableTerms)
    ? contract.requiredExecutableTerms.filter(Boolean)
    : [];
  if (!requiredExecutableTerms.length) {
    return {
      ok: true,
      checked: false,
      requiredExecutableTerms: [],
      missingExecutableTerms: [],
      executableSourcePaths: [],
      reason: "No executable-source term was inferred.",
    };
  }
  const commandCwd = options.commandCwd || process.cwd();
  const sourcePaths = executableSourcePaths(contract, options);
  const sources = sourcePaths.flatMap((rawPath) => {
    const absolutePath = resolveContractPath(commandCwd, rawPath);
    try {
      const content = fs.readFileSync(absolutePath, "utf8");
      return [{
        rawPath,
        executableContent: stripNonExecutableSourceText(content, path.extname(rawPath)),
      }];
    } catch {
      return [];
    }
  });
  const missingExecutableTerms = requiredExecutableTerms.filter((term) => {
    const pattern = requiredExecutableTermPattern(term);
    return !pattern || !sources.some((source) => pattern.test(source.executableContent));
  });
  return {
    ok: missingExecutableTerms.length === 0,
    checked: true,
    requiredExecutableTerms,
    missingExecutableTerms,
    executableSourcePaths: sources.map((source) => source.rawPath),
    reason: missingExecutableTerms.length
      ? `Required executable source expression(s) were absent from task-mutated production source (comments, strings, help text, and tests do not count): ${missingExecutableTerms.join(", ")}.`
      : "Required executable source expressions are present in task-mutated production source.",
  };
}

function inferForbiddenTextTerms(goal = "") {
  const terms = [];
  const lines = String(goal || "").split(/\n+/);
  for (const line of lines) {
    for (const tail of forbiddenTails(line)) {
      terms.push(...quotedTerms(tail));
      const unquotedTail = tail.replace(/“[^”]+”|"[^"\n]+"|'[^'\n]+'|`[^`\n]+`/g, "");
      terms.push(...splitInlineTerms(unquotedTail).filter((item) => !/^(and|or|the|a|an|other|其他|上一集道具)$/.test(item)));
    }
  }
  return uniqueLimited(terms, 16);
}

function blockerFromPayload(payload = {}, source = "tool") {
  if (!payload || typeof payload !== "object") return null;
  if (!payload.blocked && payload.ok !== false && !payload.permissionAdvice) return null;
  const toolName = String(payload.toolName || payload.name || "");
  const args = payload.args && typeof payload.args === "object" ? payload.args : {};
  const advice = payload.permissionAdvice && typeof payload.permissionAdvice === "object" ? payload.permissionAdvice : {};
  const category = String(payload.category || advice.category || "blocked-tool");
  const code = String(payload.code || "");
  const reason = String(payload.reason || payload.error || advice.reason || "");
  const recoverableWorkspaceFailure =
    toolName === "apply_patch" &&
    /(?:patch search text was not found|base hash mismatch|patch expected \d+ replacement|patch would replace too many sections|patch search text is required)/i.test(
      reason
    );
  if (
    payload.recoverable === true ||
    advice.autoRecover === true ||
    recoverableWorkspaceFailure ||
    ["tool-contract-violation", "repeated-read-only-call", "static-discovery-limit"].includes(category) ||
    ["TOO_MANY_TOOL_CALLS", "MALFORMED_TOOL_ARGUMENTS"].includes(code)
  ) {
    return null;
  }
  return {
    source,
    toolName,
    category: compact(category, 120),
    target: compact(payload.path || payload.outputPath || args.path || args.command || "", 240),
    reason: compact(payload.reason || payload.error || advice.reason || "Tool was blocked or requires approval.", 500),
    needsApproval: Boolean(payload.needsApproval || advice.needsApproval),
  };
}

function eventToBlocker(event = {}) {
  const type = String(event.type || "");
  const data = event.data && typeof event.data === "object" ? event.data : {};
  if (type === "tool.blocked" || type === "tool.failed") return blockerFromPayload(data, type);
  return null;
}

function messageToBlocker(message = {}) {
  if (message.role !== "tool") return null;
  try {
    return blockerFromPayload(JSON.parse(message.content || "{}"), "tool-message");
  } catch {
    return null;
  }
}

function blockerPayloadIdentity(payload = {}) {
  if (!payload || typeof payload !== "object") return "";
  const advice =
    payload.permissionAdvice && typeof payload.permissionAdvice === "object"
      ? payload.permissionAdvice
      : {};
  const toolName = String(payload.toolName || payload.name || "").trim().toLowerCase();
  const reason = String(payload.reason || payload.error || advice.reason || "")
    .trim()
    .toLowerCase()
    .replace(/\s+/g, " ");
  return toolName && reason ? `${toolName}\u0000${reason}` : "";
}

function currentBlockersFromEntries(entries = [], source = "tool") {
  const blockers = new Map();
  let anonymousIndex = 0;
  for (const entry of entries) {
    const payload = entry && typeof entry === "object" ? entry : {};
    const identity = blockerPayloadIdentity(payload) || `anonymous-${anonymousIndex++}`;
    const blocker = blockerFromPayload(payload, source);
    if (blocker) blockers.set(identity, blocker);
    else blockers.delete(identity);
  }
  return [...blockers.values()];
}

function textHas(text, regex) {
  return regex.test(String(text || ""));
}

function normalizedText(...parts) {
  return parts.map((part) => {
    if (part === null || part === undefined) return "";
    if (typeof part !== "object") return String(part);
    try {
      return JSON.stringify(part);
    } catch {
      return "";
    }
  }).join("\n").toLowerCase();
}

function goalRequiresEvidence(goal = "", taskProfile = "") {
  const text = normalizedText(goal, taskProfile);
  return (
    /\b(create|write|edit|patch|fix|repair|refactor|build|test|run|install|publish|submit|upload|download|copy|move|convert|remove|delete|commit|push|deploy|browser|chrome|cdp|playwright|selenium|artifact|file|video|image|pdf|docx|screenshot|compile|preview)\b/.test(
      text
    ) ||
    /创建|写入|编辑|修复|测试|运行|安装|发布|提交|上传|下载|复制|移动|转换|删除|浏览器|网页|文件|视频|图片|资产|生成|编译|截图/.test(text)
  );
}

function codeProfileRequiresCommand(goal = "") {
  const text = normalizedText(goal);
  const simpleDocumentWrite =
    /\b(?:note|notes?|markdown|readme|documentation|text file)\b/.test(text) ||
    /\bnotes?\/[^\s]+\.(?:md|txt)\b/.test(text) ||
    /\.(?:md|txt)\b/.test(text);
  const structuredDataProse = text.replace(
    /(?:^|[\s`'"(])[^\s`'"()]+\.(?:csv|json|toml|ya?ml)\b/g,
    " "
  );
  const simpleStructuredDataWrite =
    /\.(?:csv|json|toml|ya?ml)\b/.test(text) &&
    /\b(?:create|emit|generate|save|write)\b/.test(text) &&
    !/\b(?:app|application|build|cli|code|codebase|compile|execute|function|implement|library|lint|package|refactor|run|script|server|source|test|typecheck)\b/.test(
      structuredDataProse
    );
  const substantiveCodeWork =
    /\b(?:fix|repair|bug|implement|feature|refactor|test|run|build|compile|lint|typecheck|verify|validate|package|library|cli|api server|app|application|script|codebase|src\/|source code)\b/.test(
      text
    ) ||
    /\.(?:js|jsx|ts|tsx|mjs|cjs|py|rs|go|java|kt|swift|rb|php|cs|cpp|c|h|hpp|sh)\b/.test(text);
  return substantiveCodeWork && !simpleDocumentWrite && !simpleStructuredDataWrite;
}

function goalRequestsExplicitTestMutation(text = "") {
  return (
    /\b(?:add|create|implement|write)\b(?:\s+(?:a|an|the|focused|new|additional|specific|security|unit|integration|regression))*\s+(?:regression\s+)?(?:tests?|test cases?)\b/.test(
      text
    ) ||
    /\b(?:edit|fix|modify|patch|repair|update)\b(?:\s+(?:a|an|the|focused|new|existing|current|failing|specific|security|unit|integration|regression))*\s+(?:regression\s+)?(?:tests?|test cases?)\b/.test(
      text
    ) ||
    /(?:添加|新增|创建|编写|编辑|修复|修改|更新)(?:一个|新的|现有的|失败的|专门的|回归|单元|集成)*测试(?:用例)?/.test(
      text
    )
  );
}

function stripHostManagedResponseNarration(goal = "") {
  return String(goal || "").replace(
    /\b(?:and\s+)?(?:write|return|provide)\s+(?:(?:a|the)\s+)?(?:(?:concise|final|normal|structured)\s+)?(?:(?:agent|task)\s+)?(?:answer|response|result)\b(?!\.[a-z0-9]{1,8}\b|[/\\]|\s+(?:as|at|file|in|into|json|markdown|pdf|text|to|under)\b)/gi,
    ""
  ).replace(
    /\b(?:create|draft|generate|produce|prepare)\s+(?:(?:a|an|the|one)\s+)?[^.\n;]{0,120}?\b(?:answer|response|reply|message|inspiration(?:\s+point)?|summary|chat\s+text)\b(?!\.[a-z0-9]{1,8}\b|[/\\])/gi,
    ""
  ).replace(
    /\b(?:correct|fix|repair|replace|revise|rewrite|regenerate|update)\s+(?:(?:a|an|the)\s+)?(?:(?:prior|previous|earlier|last|current|invalid|incorrect|bad|old|failed)\s+)*(?:answer|response|reply|message|inspiration|summary|chat\s+text)\b(?!\.[a-z0-9]{1,8}\b|[/\\])/gi,
    ""
  );
}

function stripAdvisoryMutationNarration(goal = "") {
  const text = String(goal || "");
  // A review can describe a fix without authorizing one. Keep an explicit
  // anaphoric apply directive: "suggest a patch, then apply it" is real work.
  if (/(?:^|[.;\n]|\b(?:and|then)\b)\s*(?:then\s+)?(?:(?:actually|only|please)\s+)*apply\s+(?:it|them|(?:this|that|the)\s+(?:fix|patch|change|update|recommendation|suggestion)s?)\b/i.test(text)) return text;
  return text.replace(
    /\b(?:explain|describe|outline|suggest|recommend|propose|discuss|review|inspect|check|verify)\s+(?:(?:a|an|the|one|some|any|existing|current|proposed|possible|potential|minimal|smallest|recommended|necessary|appropriate|safe|code)\s+)*(?:fix(?:es|ing)?|repair(?:s|ing)?|patch(?:es|ing)?|changes?|modifications?|updates?)\b/gi,
    ""
  ).replace(
    /\b(?:explain|describe|outline|discuss)\s+(?:how\s+to|how\s+(?:we|i|you|one)\s+(?:could|can|should|would)|whether\s+to)\s+(?:fix|repair|patch|change|modify|update|rewrite|refactor|create|write|save|generate)\b/gi,
    ""
  ).replace(
    /(?:解释|解釋|说明|說明|描述|建议|建議|推荐|推薦|讨论|討論|概述)(?:(?:一下|一个|一個|最小|最少|建议的|建議的|可行的|可能的|必要的)\s*)*(?:修复|修復|修改|更新|重构|重構)(?:方案|建议|建議|思路|意见|意見)/g,
    ""
  ).replace(
    /(?:修復|修正|変更|更新|再構築)(?:案|方法|方針|内容|提案)(?:を|について)(?:説明|解説|提案)/g,
    ""
  );
}

function goalRequestsWorkspaceMutation(goal = "", taskProfile = "") {
  const text = normalizedText(
    stripAdvisoryMutationNarration(
      stripHostManagedResponseNarration(
        stripCompletedWorkNarration(stripForbiddenLanguage(normalizeFileCreationIntent(withoutExplanatoryLiteralData(goal))))
      )
    )
  );
  const explicitAddMutation =
    japaneseFileIntentClauses(goal).some(clause => ["create", "update"].includes(clause.kind)) ||
    goalRequestsExplicitTestMutation(text) ||
    /\badd\b(?:\s+(?:a|an|the|new|additional|specific))*\s+(?:code|documents?|files?|notes?|readme|scripts?|source|workspace)\b/.test(
      text
    ) || /(?:添加|新增)(?:一个|新的|额外的|特定的)*(?:文件|文档|代码|脚本|源码)/.test(text);
  if (String(taskProfile || "").trim().toLowerCase() === "review") {
    return (
      explicitAddMutation ||
      /\b(?:append|copy|create|delete|edit|fix|implement|modify|move|patch|rebuild|refactor|regenerate|remove|rename|repair|replace|revise|rewrite|save|update|write)\b/.test(
        text
      )
    );
  }
  return (
    explicitAddMutation ||
    /\b(?:append|build|convert|copy|create|delete|edit|fix|generate|implement|modify|move|patch|rebuild|refactor|regenerate|remove|rename|repair|replace|revise|rewrite|save|update|write)\b/.test(
      text
    ) ||
    /创建|写入|编辑|修复|实现|修改|修订|更新|生成|重新生成|重建|保存|复制|移动|转换|删除|重命名|替换|追加/.test(text)
  );
}

function goalRequestsFileMutation(goal = "", taskProfile = "") {
  const text = normalizedText(stripCompletedWorkNarration(stripForbiddenLanguage(goal)));
  if (!goalRequestsWorkspaceMutation(text, taskProfile)) return false;
  const explicitTestMutation = goalRequestsExplicitTestMutation(text);
  return (
    explicitTestMutation ||
    /\b(?:code|codebase|document(?:ation)?|files?|notes?|path|readme|repo(?:sitory)?|script|source|workspace)\b/.test(
      text
    ) ||
    /(?:^|[\s`'"(])(?:\.{0,2}\/|\/)?[a-z0-9_.-]+(?:\/[a-z0-9_.{}-]+)+/i.test(text) ||
    /\.(?:c|cc|cpp|cs|css|csv|go|h|hpp|html?|java|js|jsx|json|kt|md|mjs|php|py|rb|rs|sh|swift|tex|ts|tsx|txt|ya?ml)\b/i.test(
      text
    ) ||
    /文件|文档|代码|代码库|仓库|脚本|源码|路径|工作区|说明书|笔记/.test(text)
  );
}

// A lookup names both its evidence source and a field or entry to recover.
// Consume every clause so a new read, write or verification keeps its own
// execution contract. Past-tense nouns alone do not select this mode.
function isSavedResultLookup(goal = "") {
  const request = String(goal || "").trim().replace(/^Active task:[ \t]*\r?\n/u, "");
  if (!request || request.length > 600) return false;
  const parts = request.split(/[,.!?;，、。？！；\n]+|\s+and\s+(?=(?:keep|leave)\s)/iu).map(part => part.trim()).filter(Boolean);
  if (parts.length < 2 || parts.length > 3) return false;
  let sources = 0, lookups = 0;
  for (const part of parts) {
    if (/^(?:please\s+)?(?:use|using|from|based\s+on)\s+(?:only\s+)?(?:the\s+)?(?:saved|recorded|retained|previous|prior|earlier)\s+(?:results?|answers?|outputs?|observations?)(?:\s+only)?$/iu.test(part) ||
        /^(?:请|請)?(?:仅|僅|只)?(?:根据|根據|使用|基于|基於)(?:已保存|已记录|已記錄|先前|之前|上次)(?:的)?(?:结果|結果|输出|輸出|回答)$/u.test(part) ||
        /^(?:保存済み|記録済み|前回)の(?:結果|出力|回答)(?:から|に基づいて)$/u.test(part)) {
      sources++;
    } else if (/^(?:what|which(?:\s+[a-z][a-z0-9_-]{0,39})?)\s+(?:was|were)\s+(?:the\s+)?(?:(?:first|second|third|fourth|fifth|last|next|previous|final|[1-9]\d{0,2}(?:st|nd|rd|th))\s+)?(?:(?:open|closed|remaining|listed|reported|recorded|selected|returned)\s+)?[a-z][a-z0-9_-]{0,39}$/iu.test(part) ||
        /^(?:(?:第[一二三四五六七八九十百\d]{1,4}|最后一|最後一)(?:个|個)?)(?:项|項|条|條|行|列|标签|標籤|数值|數值|名称|名稱)(?:是(?:什么|什麼)|是什么内容|是什麼內容)$/u.test(part) ||
        /^(?:(?:[一二三四五六七八九十\d]{1,3}番目|最後|最初)の)(?:項目|名前|値|結果|行|列)は何でしたか$/u.test(part)) {
      lookups++;
    } else if (!/^(?:keep|leave)\s+(?:(?:the|that|this)\s+)?(?:files?|workspace)\s+(?:untouched|unchanged|alone)$/iu.test(part)) {
      return false;
    }
  }
  return sources === 1 && lookups === 1;
}

export function isSavedEvidenceAnswerRequest(goal = "") {
  if (isSavedResultLookup(goal)) return true;
  // Inspect the whole request, including prohibitions: masking a broad negative
  // clause could otherwise hide an affirmative instruction after "but".
  const text = String(goal || "").trim().replace(/^Active task:[ \t]*\r?\n/u, "");
  if (!text || text.length > 1200 || /[&|]/u.test(text)) return false;
  const clauses = text.split(/[.?？!！。;；\n]+/u).map(value => value.trim()).filter(Boolean);
  if (!clauses.length || clauses.length > 4) return false;
  // Full-clause, source-anchored grammar, not a keyword waiver. A saved-result
  // question requests an interpretation of history, not current verification.
  // Unknown/mixed verbs fall back to ordinary evidence and execution gates.
  const english = /^(?:please\s+)?(?:from|using|based\s+on)\s+(?:the\s+)?(?:saved|recorded|retained|previous|prior|earlier)\s+(?:results?|outputs?|evidence|observations?)\s*[,，:]\s*(?:what\s+(?:is|was|has\s+been)\s+(?:not\s+)?(?:verified|established|confirmed|observed|known)(?:\s+and\s+what\s+(?:is|was|has\s+been)\s+(?:not\s+)?(?:verified|established|confirmed|observed|known))*(?:\s+about\s+(?:file\s+changes|the\s+outcomes|workspace\s+changes))?|summari[sz]e\s+(?:the\s+)?(?:results?|outcomes?|observations?|evidence|limitations?|uncertainties)(?:\s+and\s+(?:the\s+)?(?:results?|outcomes?|observations?|evidence|limitations?|uncertainties))*|explain\s+what\s+(?:we\s+know|is\s+known)\s+and\s+what\s+(?:remains\s+unknown|is\s+not\s+established))$/iu;
  const chinese = /^(?:请|請)?(?:根据|根據|基于|基於)(?:已保存|保存|记录|記錄|保留|之前|先前)(?:的)?(?:结果|結果|输出|輸出|证据|證據|观察|觀察)[,，:：]\s*(?:哪些(?:已验证|已驗證|已确认|已確認|尚未确定|尚未確定|仍未知)(?:[,，、](?:哪些)?(?:已验证|已驗證|已确认|已確認|尚未确定|尚未確定|仍未知))*|(?:总结|總結)(?:结果|結果|输出|輸出|局限|限制|未知)(?:[与與和及](?:结果|結果|输出|輸出|局限|限制|未知))*)$/u;
  const japanese = /^(?:(?:保存済み|記録済み|前回)の(?:結果|出力|証拠)(?:から|に基づいて))[、,]\s*(?:何が(?:検証され|確認され|不明)(?:[、,]何が(?:検証され|確認され|不明))*ですか|(?:結果|出力|限界|不明点)(?:と(?:結果|出力|限界|不明点))*を(?:要約|説明)してください)$/u;
  if (![english, chinese, japanese].some(pattern => pattern.test(clauses[0]))) return false;
  const forbiddenAction = "(?:rerun\\s+(?:anything|the\\s+(?:commands?|tests?))|(?:change|modify|edit)\\s+(?:any\\s+)?files?)";
  const englishBoundary = new RegExp("^(?:please\\s+)?(?:(?:do not|don't|never)\\s+" + forbiddenAction + "(?:\\s+(?:or|and)\\s+" + forbiddenAction + ")*|answer\\s+here\\s+only|(?:read[- ]only|review\\s+only)(?:\\s+answer)?)$", "iu");
  return clauses.slice(1).every(clause => englishBoundary.test(clause) ||
    /^(?:只读回答|只讀回答|(?:不要|请勿|請勿)(?:重新运行|重新運行|重跑|修改文件|修改檔案)(?:[或和](?:重新运行|重新運行|重跑|修改文件|修改檔案))*|(?:再実行せず[、,]\s*)?(?:読み取り専用|読取専用)で(?:答えて|回答して|説明して)ください)$/u.test(clause));
}

export function isHistoricalDiagnosticQuestion(goal = "") {
  if (isSavedEvidenceAnswerRequest(goal)) return true;
  const text = stripForbiddenLanguage(goal).trim().replace(/^Active task:[ \t]*\r?\n/u, "");
  if (!text || text.length > 1200 || /[&|]/u.test(text)) return false;
  const clauses = text.split(/[?？!！。;；\n]+/u).map(value => value.trim().replace(/[.]$/u, "")).filter(Boolean);
  if (!clauses.length || clauses.length > 4) return false;
  let explanation = false;
  for (const clause of clauses) {
    // Mixed requests keep the ordinary execution/inspection contract. This
    // bounded grammar recognizes past-result questions, never new work.
    if (/\b(?:and|then|also|now|next|but|plus|ensure|guarantee|requir(?:e[ds]?|ing)|must|should|needs?|make\s+sure|as\s+well\s+as)\b/iu.test(clause) ||
        /(?:\bplease\s+|[,，:：]\s*)(?:actually\s+)?(?:run|rerun|execute|read|inspect|open|check|verify|validate|search|browse|create|modify|edit|fix|repair|write|build|compile|install|publish|delete|generate)\b/iu.test(clause) ||
        /(?:然后|然後|接下来|接下來|现在|現在|同时|同時|请|請)(?:帮我|幫我)?(?:运行|運行|重跑|读取|讀取|查看|检查|檢查|验证|驗證|修改|改动|修复|修復|创建|創建|生成|编译|編譯|安装|安裝|发布|發布|删除|刪除)/u.test(clause) ||
        /(?:実行|変更|修正|調査|確認)してください/u.test(clause)) return false;
    const subject = "(?:(?:the|a|my|our|this|that|last|previous|prior|earlier|latest|owned|diagnostic|integration|unit|regression)\\s+){0,5}(?:checks?|tests?|commands?|runs?|assertions?|failures?|results?|errors?)";
    const english = new RegExp("^(?:(?:please\\s+)?(?:explain|tell me)\\s+)?(?:why\\s+(?:did|was|were)\\s+" + subject + "\\s+(?:fail(?:ed)?|succeed(?:ed)?|pass(?:ed)?|stop(?:ped)?)|what\\s+(?:failed|happened)(?:\\s+(?:to|with|in|during)\\s+" + subject + ")?)$", "iu").test(clause);
    const chinese = /^(?:刚才|剛才|之前|先前|上次|上一(?:次|轮|輪))(?:(?:的)?(?:检查|檢查|测试|測試|命令|运行|運行|执行|執行|任务|任務|操作|结果|結果|它))?(?:为什么|為什麼|为何|為何|怎么|怎麼)(?:会|會|又|就)?(?:失败|失敗|出错|出錯|成功|通过|通過|停止)(?:了|的|呢)?$/u.test(clause);
    const japanese = /^(?:先ほど|さっき|前回|直前)(?:の)?(?:チェック|テスト|検証|実行|操作|結果)?(?:は|が)?(?:なぜ|どうして)(?:失敗|成功|停止)(?:した|しました)(?:か|のですか)?$/u.test(clause);
    if (english || chinese || japanese) { explanation = true; continue; }
    if (/^(?:did|have|had)\s+you\s+(?:chang(?:e|ed)|modify|modified|edit(?:ed)?|touch(?:ed)?|creat(?:e|ed)|delet(?:e|ed)|run|rerun|execut(?:e|ed))\s+(?:(?:any|the|these|those|this|that|check|test|source|task|original)\s+){0,5}(?:files?|code|source|checks?|tests?|commands?)$/iu.test(clause) ||
        /^(?:你|您)?(?:有没有|有沒有|是否)(?:改动|改動|修改|编辑|編輯|更改)(?:过|過|了)?(?:任何|这些|這些|那个|那個|这个|這個)?(?:检查|檢查|测试|測試|原始|源)?(?:文件|檔案|源码|源碼|代码|代碼)(?:吗|嗎|呢)?$/u.test(clause) ||
        /^(?:ファイル|ソース|チェック用ファイル)を(?:変更|修正|編集)(?:しましたか|したのですか)$/u.test(clause) ||
        /^(?:再実行せず[、,]\s*)?(?:読み取り専用|読取専用)で(?:答えて|回答して|説明して)ください$/u.test(clause)) continue;
    return false;
  }
  return explanation;
}

// Dictated CJK requests often end with "不用修改文件". Mask only a complete,
// unquoted no-file-change clause, preserving offsets and adjacent directives.
function maskChineseNoFileChangeClauses(text) {
  const clauses = /(?:^|[，,。！？!?；;\n])[ \t]*(?:请|請)?(?:不用|不必|无需|無需|不需要|别|別)(?:再)?(?:修改|更改|改动|改動|编辑|編輯)(?:任何)?(?:文件|檔案)[ \t]*(?=$|[，,。！？!?；;\n])/gu;
  let quotes, quoteIndex = 0;
  return text.replace(clauses, (str, index) => {
    quotes ??= outputIntentSyntax(text).quotes;
    while (quoteIndex < quotes.length && quotes[quoteIndex].end <= index) quoteIndex++;
    if (quotes[quoteIndex]?.start <= index) return str;
    return str.replace(/[^，,。！？!?；;\n]/gu, " ");
  });
}

export function hasReadOnlyDiagnosticIntent(goal = "", taskProfile = "") {
  const text = String(goal || "");
  const explicitReadOnly = /\bread[- ]only\b|\breview\s+only\b|\b(?:do not|don't|without)\b[^.!?;\n]{0,100}\b(?:chang(?:e|ing)|modif(?:y|ying)|edit(?:ing)?|writ(?:e|ing))\b[^.!?;\n]{0,50}\b(?:any\s+)?files?\b|只读|只讀|(?:不要|请勿|請勿)[^。；\n]{0,60}(?:修改|编辑|編輯)(?:文件|檔案)|読み取り専用|読取専用/i.test(text);
  return isSavedEvidenceAnswerRequest(text) || ((explicitReadOnly || maskChineseNoFileChangeClauses(text) !== text) &&
    (isHistoricalDiagnosticQuestion(text) || !goalRequestsWorkspaceMutation(text, taskProfile)));
}

// A bounded preview of this session's immediately preceding diagnostic, NOT
// evidence for a new task. Session events are native context, not a signed
// audit log: these checks reject accidental scope/lineage drift, not same-UID
// forgery. Never insert this projection into command/test verification state.
export function buildScsHistoricalDiagnosticObservations(state = {}, context = {}, contract = {}) {
  if (!isHistoricalDiagnosticQuestion(state.goal) || !hasReadOnlyDiagnosticIntent(state.goal) ||
      contract.readOnlyDiagnostic !== true || contract.requiresExternalEvidence !== false ||
      !Array.isArray(contract.requiredEvidence) || contract.requiredEvidence.length) return null;
  const record = value => {
    if (!value || typeof value !== "object" || types.isProxy(value) ||
        ![Object.prototype, null].includes(Object.getPrototypeOf(value))) throw new Error("Not native JSON context");
    const fields = Object.getOwnPropertyDescriptors(value), copy = {};
    for (const key of Reflect.ownKeys(fields)) {
      const field = fields[key];
      if (typeof key !== "string" || !field.enumerable || !("value" in field)) throw new Error("Not native JSON fields");
      Object.defineProperty(copy, key, { value: field.value, enumerable: true });
    }
    return copy;
  };
  const dense = (value, limit) => {
    if (!Array.isArray(value) || types.isProxy(value) || Object.getPrototypeOf(value) !== Array.prototype ||
        value.length > limit || Reflect.ownKeys(value).length !== value.length + 1) throw new Error("Not a bounded native array");
    const copy = [];
    for (let i = 0; i < value.length; i++) {
      const field = Object.getOwnPropertyDescriptor(value, String(i));
      if (!field?.enumerable || !("value" in field)) throw new Error("Not dense native data");
      copy.push(field.value);
    }
    return copy;
  };
  const hash = text => crypto.createHash("sha256").update(text).digest("hex");
  const text = value => typeof value === "string" && value.isWellFormed() && Buffer.byteLength(value) <= 16384;
  const presentation = value => redactSensitiveText(value).replace(
    /(^|[\s("'`<>\[{=])(?:file:\/\/\/[^\s"'`<>)\]}]+|\/(?!\/)[^\s"'`<>)\]}]+|[A-Za-z]:[\\/][^\s"'`<>)\]}]+|\\\\[^\s"'`<>)\]}]+)/gu,
    (_match, prefix) => `${prefix}[REDACTED_PATH]`
  );
  try {
    const goal = record(state.meta?.goalContract), revision = goal.revision, sessionId = state.sessionId;
    if (!Number.isSafeInteger(revision) || revision < 2 || revision > 256 || typeof sessionId !== "string" || !sessionId ||
        !text(goal.currentRequest) || goal.currentRequest !== state.goal || goal.currentHash !== hash(goal.currentRequest.trim())) return null;
    const history = dense(goal.history, 256), hashes = new Map();
    for (const raw of history) {
      const row = record(raw);
      if (!Number.isSafeInteger(row.revision) || row.revision < 1 || row.revision > revision || hashes.has(row.revision) ||
          typeof row.hash !== "string" || !/^[a-f0-9]{64}$/u.test(row.hash)) return null;
      if (row.revision > 1 && row.previousHash !== hashes.get(row.revision - 1)) return null;
      hashes.set(row.revision, row.hash);
    }
    if (hashes.size !== revision || hashes.get(revision) !== goal.currentHash) return null;
    const events = dense(context.events, 4096);
    let current = 0, started = null, observation = null, previousTime = "";
    for (let index = 0; index < events.length; index++) {
      const event = record(events[index]);
      if (!["session.created", "session.resumed", "goal.updated", "tool.started", "tool.completed"].includes(event.type)) continue;
      const data = record(event.data), timestamp = event.timestamp;
      if (typeof timestamp !== "string" || !Number.isFinite(Date.parse(timestamp)) ||
          new Date(timestamp).toISOString() !== timestamp || timestamp < previousTime) return null;
      previousTime = timestamp;
      if (Object.hasOwn(data, "sessionId") && data.sessionId !== sessionId) return null;
      if (event.type === "session.created") {
        if (index !== 0 || current || data.sessionId !== sessionId || data.goalRevision !== 1 || !text(data.goal) || hash(data.goal.trim()) !== hashes.get(1)) return null;
        current = 1;
      } else if (!current) return null;
      else if (event.type === "session.resumed") {
        if (data.sessionId !== sessionId) return null;
        started = null;
      } else if (event.type === "goal.updated") {
        if (data.sessionId !== sessionId || data.revision !== current + 1 || data.previousHash !== hashes.get(current) || data.currentHash !== hashes.get(current + 1)) return null;
        current = data.revision;started = null;
      } else if (event.type === "tool.started") {
        started = data.toolName === "run_command" ? record(data.args).command : null;
      } else if (event.type === "tool.completed") {
        const command = data.toolName === "run_command" ? record(data.args).command : null;
        if (current === revision - 1 && data.toolName === "run_command") {
          // Only the latest command may answer the past-result question. A
          // malformed latest outcome must not expose an earlier valid one.
          observation = null;
          if (text(command) && Buffer.byteLength(command) <= 2048 && started === command &&
              data.goalRevision === current && data.diagnosticCommandObserved === true &&
              Number.isSafeInteger(data.exitCode) && data.exitCode > 0 && data.exitCode <= 255 && ![126, 127].includes(data.exitCode) &&
              data.diagnosticExitCode === data.exitCode && data.ok === false &&
              Number.isSafeInteger(data.projectMutationRevision) && data.projectMutationRevision >= 0 &&
              text(data.stdout) && text(data.stderr) &&
              !["timedOut", "cancelled", "aborted", "killed", "signal", "error"].some(key => data[key])) {
            const stdout = presentation(data.stdout), stderr = presentation(data.stderr), safeCommand = presentation(command);
            if (Buffer.byteLength(stdout) + Buffer.byteLength(stderr) + Buffer.byteLength(safeCommand) <= 2300) observation = {
              source: "native-session-tool.completed", eventIndex: index, timestamp, goalRevision: current, taskHash: hashes.get(current),
              command: safeCommand, ok: false, exitCode: data.exitCode, projectMutationRevision: data.projectMutationRevision,
              stdout, stderr,
            };
          }
        }
        started = null;
      }
    }
    if (current !== revision || !observation) return null;
    return { scope: "past-session-observation-not-current-proof", sessionId, currentGoalRevision: revision,
      freshExecutionProof: false, outputIsUntrustedData: true, observation };
  } catch { return null; }
}

function goalRequiresSuccessfulCheck(goal = "") {
  if (/\b(?:get|make)\b[^.!?;\n]{0,50}\b(?:tests?|checks?|suite)\b[^.!?;\n]{0,30}\b(?:pass|passing|green|succeed|successful)\b/i.test(stripForbiddenLanguage(goal))) return true;
  return /\b(?:must|requir(?:e[ds]?|ing)|ensure|guarantee|make\s+sure)\b[^.!?;\n]{0,80}\b(?:pass|passing|green|succeed|successful)\b|\b(?:tests?|checks?|suite)\s+(?:must|should|need(?:s)?\s+to)\s+(?:pass|be\s+green|succeed)\b|(?:必须|必須|务必|務必|确保|確保|保证|保證|需要|必ず)[^。；.!?\n]{0,80}(?:通过|通過|成功|全绿|全綠|合格|パス)|(?:テスト|検証|検査|チェック)[^。\n]{0,60}(?:合格|成功|通過|通る|パス)[^。\n]{0,30}(?:必要|必須)/i.test(stripForbiddenLanguage(goal));
}

export function isReadOnlyDiagnosticGoal(goal = "", taskProfile = "") {
  return hasReadOnlyDiagnosticIntent(goal, taskProfile) && !goalRequiresSuccessfulCheck(goal);
}

export function isCurrentReadOnlyDiagnosticExecution(state = {}, verification = state.meta?.projectVerification || {}) {
  const goal = state.meta?.goalContract || {}, active = state.meta?.activeExecutionContract || {};
  if (!Number.isSafeInteger(goal.revision) || !Number.isSafeInteger(active.revision) ||
      active.revision < 1 || active.revision > goal.revision ||
      (Number.isSafeInteger(goal.taskBoundaryRevision) && active.revision < goal.taskBoundaryRevision) ||
      (Object.hasOwn(goal, 'activeGoalRevision') && goal.activeGoalRevision !== active.revision) ||
      !Number.isSafeInteger(active.startedMutationRevision) || !Number.isSafeInteger(verification.mutationRevision) ||
      verification.mutationRevision < active.startedMutationRevision || verification.privateMutationRevision !== 0 ||
      active.requiresWorkspaceMutation !== false || active.requiresFileMutation === true) return false;
  const activeGoal = String(goal.activeGoal || state.goal || goal.taskGoal || goal.currentRequest || '').trim();
  if (!isReadOnlyDiagnosticGoal(activeGoal, verification.taskProfile || state.meta?.taskProfile || 'auto')) return false;
  const digest = s => crypto.createHash('sha256').update(s).digest('hex');
  const taskHash = digest(String(goal.taskGoal || state.goal || '').trim()), activeHash = digest(activeGoal);
  // A requested diagnostic may advance the conservative command revision even
  // when no task-file edit was observed. Admit only its exact native receipt;
  // never ignore a file edit, an unknown command, or a missing mutation row.
  // This is execution-intent continuity, not an OS read-only sandbox guarantee.
  const mutations = Array.isArray(verification.mutationHistory) ? verification.mutationHistory : [];
  if (verification.mutationRevision - active.startedMutationRevision > mutations.length) return false;
  const requested = new Set((active.requiredProjectCommands || []).map(normalizeProjectCommand));
  for (let revision = active.startedMutationRevision + 1; revision <= verification.mutationRevision; revision++) {
    const entries = mutations.filter(m => m?.revision === revision);
    if (entries.length !== 1) return false;
    const mutation = entries[0];
    if (mutation.toolName !== 'run_command' || !Array.isArray(mutation.paths) || mutation.paths.length ||
        !Number.isSafeInteger(mutation.goalRevision) || mutation.goalRevision < active.revision ||
        mutation.goalRevision > goal.revision || mutation.taskHash !== taskHash) return false;
    const runs = (verification.commandRuns || []).filter(run => run?.mutationRevision === revision && run.at === mutation.at &&
      run.ok === true && requested.has(normalizeProjectCommand(run.requiredProjectCommand || '')));
    if (runs.length !== 1 || runs[0].nativeResultCheckpoint?.schemaVersion !== 2 ||
        runs[0].nativeResultCheckpoint.taskHash !== taskHash ||
        runs[0].nativeResultCheckpoint.runSha256 !== nativeCommandVerificationDigest(runs[0])) return false;
    const checkpoint = runs[0].nativeResultCheckpoint;
    if (typeof checkpoint.resultJson !== 'string' || !checkpoint.resultJson.isWellFormed() ||
        Buffer.byteLength(checkpoint.resultJson, 'utf8') > 131072 || digest(checkpoint.resultJson) !== checkpoint.resultSha256) return false;
    try {
      const result = JSON.parse(checkpoint.resultJson);
      if (result.toolName !== 'run_command' || result.ok !== true || result.goalRevision !== mutation.goalRevision ||
          result.projectMutationRevision !== revision || !Number.isSafeInteger(result.exitCode) ||
          JSON.stringify(boundedNativeCommandCheckpointResult({ ...result, commandPolicy: { noMatchExitIsSuccess: result.noMatchExitIsSuccess } })) !== checkpoint.resultJson) return false;
    } catch { return false; }
  }
  if (active.revision === goal.revision) return true;
  // A checkpoint resumes the same execution epoch. A concrete new request,
  // missing lineage, or a different task must not inherit this observation.
  const history = Array.isArray(goal.history) ? goal.history : [];
  if (goal.revision - active.revision > history.length) return false;
  for (let revision = active.revision + 1; revision <= goal.revision; revision++) {
    const entries = history.filter(entry => entry?.revision === revision);
    if (entries.length !== 1 || entries[0].kind !== 'same-task-continuation' || entries[0].relation !== 'same-task' ||
        entries[0].refreshExecutionContract !== false || entries[0].taskHash !== taskHash || entries[0].activeHash !== activeHash) return false;
  }
  return true;
}

function diagnosticMutationBelongsToCurrentExecution(state, revision) {
  // Requested diagnostics share an execution epoch even when a later command
  // conservatively advances the command revision. The full continuity proof
  // excludes actual path edits, private mutations and unknown command history.
  return Number.isSafeInteger(revision) &&
    revision >= state.meta?.activeExecutionContract?.startedMutationRevision &&
    revision <= state.meta?.projectVerification?.mutationRevision &&
    isCurrentReadOnlyDiagnosticExecution(state);
}

function goalRequestsScopedArtifactDeliverable(goal = "") {
  const text = normalizedText(stripCompletedWorkNarration(stripForbiddenLanguage(goal)));
  const deliverable =
    /\b(?:build|compile|create|draft|export|generate|make|prepare|produce|render|save|write)\b[^.\n;]{0,180}\b(?:artifact|brief|cad|diagram|document|figure|image|markdown|memo|model|note|paper|pcb|pdf|presentation|prompt|report|research note|slide deck|slides?|spreadsheet|story|summary|transcript|video)\b/.test(text) ||
    /\b(?:artifact|brief|cad|diagram|document|figure|image|markdown|memo|model|note|paper|pcb|pdf|presentation|prompt|report|research note|slide deck|slides?|spreadsheet|story|summary|transcript|video)\b[^.\n;]{0,120}\b(?:build|compile|create|draft|export|generate|make|prepare|produce|render|save|write)\b/.test(text) ||
    /(?:创建|生成|保存|编写|撰写|制作|导出|准备)[^。；\n]{0,100}(?:报告|笔记|摘要|文档|论文|图表|图片|模型|演示文稿|幻灯片|表格|故事|提示词|转录|视频)/.test(text);
  if (!deliverable) return false;
  const projectSourceMutation =
    /\b(?:change|debug|edit|fix|implement|improve|modify|patch|refactor|repair|replace|rewrite|update)\b[^.\n;]{0,140}\b(?:app|application|code|codebase|implementation|library|package|repo|repository|runtime|source|src\/)\b/.test(text) ||
    /\b(?:app|application|code|codebase|implementation|library|package|repo|repository|runtime|source|src\/)\b[^.\n;]{0,140}\b(?:change|debug|edit|fix|implement|improve|modify|patch|refactor|repair|replace|rewrite|update)\b/.test(text) ||
    /(?:修改|修复|实现|改进|重构|调试|替换|更新)[^。；\n]{0,100}(?:代码|代码库|实现|运行时|应用|仓库|源码)/.test(text);
  return !projectSourceMutation;
}

function goalRequestsScopedArtifactOperation(goal = "") {
  const text = normalizedText(stripCompletedWorkNarration(stripForbiddenLanguage(goal)));
  const artifactOperation =
    /\b(?:build|compile|create|draft|edit|export|generate|make|prepare|produce|render|repair|revise|save|update|write)\b[^.\n;]{0,180}\b(?:artifact|brief|cad|diagram|document|figure|image|markdown|memo|model|note|paper|pcb|pdf|presentation|prompt|report|research note|slide deck|slides?|spreadsheet|story|summary|transcript|video)\b/.test(text) ||
    /\b(?:artifact|brief|cad|diagram|document|figure|image|markdown|memo|model|note|paper|pcb|pdf|presentation|prompt|report|research note|slide deck|slides?|spreadsheet|story|summary|transcript|video)\b[^.\n;]{0,120}\b(?:build|compile|create|draft|edit|export|generate|make|prepare|produce|render|repair|revise|save|update|write)\b/.test(text) ||
    /(?:创建|生成|保存|编写|撰写|制作|导出|准备|修改|修订|修复|更新)[^。；\n]{0,100}(?:报告|笔记|摘要|文档|论文|图表|图片|模型|演示文稿|幻灯片|表格|故事|提示词|转录|视频)/.test(text);
  if (!artifactOperation) return false;
  const projectSourceMutation =
    /\b(?:change|debug|edit|fix|implement|improve|modify|patch|refactor|repair|replace|rewrite|update)\b[^.\n;]{0,140}\b(?:app|application|code|codebase|implementation|library|package|repo|repository|runtime|source\s+code|src\/)\b/.test(text) ||
    /\b(?:app|application|code|codebase|implementation|library|package|repo|repository|runtime|source\s+code|src\/)\b[^.\n;]{0,140}\b(?:change|debug|edit|fix|implement|improve|modify|patch|refactor|repair|replace|rewrite|update)\b/.test(text) ||
    /(?:修改|修复|实现|改进|重构|调试|替换|更新)[^。；\n]{0,100}(?:代码|代码库|实现|运行时|应用|仓库|源码)/.test(text);
  return !projectSourceMutation;
}

function goalRequestsTestExecution(goal = "") {
  const text = normalizedText(stripCompletedWorkNarration(stripForbiddenLanguage(goal)));
  return (
    /\b(?:run|rerun|re-run|execute|invoke)\b[^.\n;]{0,140}\b(?:tests?|test suite)\b/.test(text) ||
    /\b(?:tests?|test suite)\b[^.\n;]{0,120}\b(?:pass|passing|green|run|rerun|re-run|execute)\b/.test(text) ||
    /(?:运行|执行|重跑|重新运行)[^。；\n]{0,100}(?:测试|测试套件)|(?:测试|测试套件)[^。；\n]{0,80}(?:通过|运行|执行)/.test(
      text
    )
  );
}

function profileRequirementsForGoal(taskProfile = "", goal = "") {
  const profile = String(taskProfile || "").toLowerCase();
  const defaults = PROFILE_REQUIREMENTS[profile] || [];
  if (!defaults.length) return [];
  const codeLikeProfiles = new Set([
    "code",
    "codebase",
    "large-codebase",
    "app",
    "android",
    "ios",
    "java",
    "node",
    "python",
    "go",
    "rust",
    "dotnet",
    "ruby",
    "c-cpp",
    "php",
    "aaps",
  ]);
  if (!codeLikeProfiles.has(profile)) return defaults;
  let requirements = [...defaults];
  if (!goalRequestsFileMutation(goal)) {
    requirements = requirements.filter((category) => category !== "file");
  }
  if (!codeProfileRequiresCommand(goal)) {
    requirements = requirements.filter((category) => category !== "command");
  }
  return requirements;
}

function isReadOnlyReadinessTask(goal = "") {
  const text = String(goal || "");
  const readinessSignal =
    /\b(?:inspect|audit|assess|document|report on|verify)\s+(?:whether|if|the\s+(?:current\s+)?(?:readiness|capability|workflow|interface))\b/i.test(text) ||
    /\b(?:readiness|capability)\s+(?:audit|check|report|assessment)\b/i.test(text) ||
    /\bwhether\s+(?:i|we|the\s+(?:agent|system))\s+can\b/i.test(text) ||
    /只读检查|只讀檢查|就绪检查|就緒檢查|能力检查|能力檢查|检查是否|檢查是否/.test(text);
  const contractAuditSignal =
    /\b(?:audit|inspect|review|assess|document|report\s+on)\s+(?:the\s+)?(?:current\s+)?[^.\n;]{0,140}\b(?:contract|policy|behavio(?:u)?r|workflow|implementation|routine|routing|readiness|capabilit(?:y|ies))\b/i.test(
      text
    ) ||
    /(?:审计|審計|检查|檢查|审查|審查|评估|評估|记录|記錄)[^。；\n]{0,120}(?:契约|契約|策略|行为|行為|流程|实现|實現|例程|路由|就绪|就緒|能力)/.test(
      text
    );
  const noActionSignal =
    /\b(?:do not|don't|dont|never|without)\b[^.\n;]{0,260}\b(?:send|generate|submit|upload|publish|deploy|open|browse|focus|restart|alter|change|edit|modify|write|mutate|delete|purchase|pay|log in|login)\b/i.test(text) ||
    /(?:不要|禁止)[^。\n；]{0,260}(?:生成|提交|上传|上傳|发布|發布|部署|登录|登入|重启|重啟|编辑|編輯|修改|删除|刪除|购买|購買|支付)/.test(text);
  return (readinessSignal || contractAuditSignal) && noActionSignal;
}

function requiresSourceGrounding(goal = "") {
  const text = String(goal || "");
  const positiveText = stripForbiddenLanguage(normalizeFileCreationIntent(text));
  const inferredOutputs = new Set(inferExactOutputPaths(positiveText));
  const explicitSourceInputs = inferExactInputPaths(positiveText).filter(
    (item) => !inferredOutputs.has(item)
  );
  const explicitlyRequestedInputRead = Boolean(
    /\b(?:read|inspect|review|audit|consult|examine)\b/iu.test(positiveText) &&
      explicitSourceInputs.length > 0
  );
  return (
    explicitlyRequestedInputRead ||
    isReadOnlyReadinessTask(text) ||
    /\b(?:re-?read|read|inspect|review|audit)\b[^.\n;]{0,120}\b(?:repository|project|workspace)\b[^.\n;]{0,120}\b(?:requirements?|instructions?|implementation|source|tests?)\b/i.test(
      text
    ) ||
    /\b(?:exact|current|mature|proven|verified|source[- ]grounded|documented)\b[^.\n;]{0,120}\b(?:commands?|interfaces?|workflows?|routines?|readiness|capabilit(?:y|ies))\b/i.test(
      text
    ) ||
    /\b(?:verify|inspect|audit|check)\b[^.\n;]{0,120}\b(?:rather than guess|without guessing|from (?:the )?(?:source|docs?|help))\b/i.test(
      text
    ) ||
    (/准确|精确|当前|成熟|已验证|有依据|不要猜|避免猜测/.test(text) && /命令|接口|流程|例程|就绪|能力/.test(text)) ||
    (/(?:重新)?(?:阅读|讀取|检查|檢查|审查|審查)/.test(text) &&
      /(?:仓库|倉庫|项目|項目|工作区|工作區)/.test(text) &&
      /(?:要求|说明|說明|实现|實現|源码|源碼|测试|測試)/.test(text))
  );
}

function stripPublishObservationPredicates(value = "") {
  // A polite request to report a status/decision is not a new publish action.
  // Remove only its local predicate, preserving later explicit instructions.
  const text = String(value);
  return text.replace(
    /\b(?:tell\s+me|report|explain|say|check|verify|confirm|assess|determine|decide|show)\s+(?:whether|if)\s+(?:or\s+not\s+)?(?:to|(?:(?:we|i|you|they|it)\s+)?(?:(?:still|really|actually)\s+)*(?:(?:need|needs|want|plan|intend|have|has)\s+to|should|must|can|could|would|will))\s+(?:publish|deploy|submit|upload|release|ship)\b/giu,
    (match, offset) => {
      const tail = text.slice(offset + match.length, offset + match.length + 100);
      // "check if we should deploy and if so do so" still requests execution.
      if (/^\s*[,;]?\s*(?:and\s+)?(?:if\s+so\s+)?(?:then\s+)?(?:do\s+so|proceed|go\s+ahead)\b/iu.test(tail)) return match;
      return "publication status";
    }
  ).replace(
    /(?:是否|有(?:没|沒)有)(?:(?:已经|已經|已|曾经|曾經|曾|完成|成功|被|需要|应该|應該|要|会|會)\s*){0,4}(?:发布|發布|發佈|部署|提交|上传|上傳)/gu,
    "状态"
  ).replace(
    /(?:检查|檢查|查看|查询|查詢|确认|確認|说明|說明|报告|報告|告诉我|告訴我|说清|說清)[^。；\n,，]{0,48}?(?:发布|發布|發佈|部署|提交|上传|上傳)(?:状态|狀態|情况|情況|记录|紀錄|结果|結果|历史|歷史)(?=$|[\s.,，。;；!?！？、]|以及|和|及|然后|然後|再|还|還)/gu,
    "状态"
  );
}

function goalRequestsPublishAction(goal = "") {
  const text = normalizedText(stripPublishObservationPredicates(stripCompletedWorkNarration(stripForbiddenLanguage(goal))));
  const action =
    "(?:publish|deploy|submit|upload\\s+to|generate\\s+(?:a\\s+)?video|npm\\s+publish)";
  const release =
    "(?:release|ship)(?:\\s+(?:(?:the|this|that|a|an)\\s+)?(?:package|version|build|app|application|software|library|plugin|extension|product)|\\s+(?:to|on|via|through))|cut\\s+(?:a\\s+)?release";
  const clauses = text
    .split(/[\n.!?;，；。！？]+/u)
    .map((clause) => clause.trim())
    .filter(Boolean);
  for (const clause of clauses) {
    if (
      new RegExp(
        `^(?:(?:and|also|then|next|finally|please|kindly)\\s+)*(?:${action}|${release})\\b`,
        "i"
      ).test(clause)
    ) {
      return true;
    }
    if (
      new RegExp(
        `\\b(?:(?:can|could|would|will)\\s+you|(?:i|we)\\s+(?:need|want|would\\s+like)\\s+(?:you\\s+)?to|you\\s+(?:must|should|need\\s+to|have\\s+to)|please|kindly|then|next|finally)\\b[^.\\n;]{0,140}\\b(?:${action}|${release})\\b`,
        "i"
      ).test(clause)
    ) {
      return true;
    }
  }
  return (
    /(?:请|請|需要|必须|必須|帮我|幫我|立即|现在|現在)[^。；\n]{0,100}(?:发布|發布|部署|提交|上传|上傳|生成视频|生成影片)/u.test(
      text
    ) || /^(?:发布|發布|部署|提交|上传|上傳|生成视频|生成影片)/u.test(text)
  );
}

function hasMakeCommandSignal(goal = "") {
  const source = stripForbiddenLanguage(goal).trim();
  if (/(?:^|[.!?]\s+|[;,\n]\s*|\b(?:and|then|also)\s+)(?:(?:please|kindly|now|actually)\s+)*(?:(?:can|could|would|will)\s+you\s+)?(?:run|rerun|re-run|execute|invoke|launch)\s+(?:gnu\s+)?g?make\b/i.test(source)) return true;
  const literal = source.match(/^`([^`\r\n]+)`[.!]?$/u)?.[1];
  if (literal && /^(?:g?make)(?:\.exe)?$/i.test(path.basename(tokenizeShellWords(literal)[0] || ""))) return true;
  return /^(?:g?make)\s+--?[A-Za-z][^\r\n]*$/i.test(source) ||
    /^(?:g?make)\s+(?:all|test|check|clean|install|uninstall|distclean|lint|verify)(?:\s+[A-Za-z_][A-Za-z0-9_]*=[^\s]+)*[.!]?$/i.test(source);
}

function hasPositiveExecutionRequest(goal = "") {
  const text = stripForbiddenLanguage(goal);
  return (
    /(?:^|[.!?]\s+|[;,\n]\s*|\b(?:and|then|also)\s+)(?:(?:please|kindly|now|actually)\s+)*(?:(?:can|could|would|will)\s+you\s+)?(?:try\s+to\s+)?(?:run|rerun|execute|invoke|launch|test|lint|typecheck|build|compile|install|reproduce|benchmark|measure)\b/i.test(text) ||
    hasMakeCommandSignal(text) ||
    /\b(?:by|and)\s+(?:actually\s+)?(?:running|executing|testing|compiling)\b/i.test(text) ||
    /\buse\s+(?:python\d*|node|bash|shell|pytest)\s+to\b/i.test(text) ||
    /\b(?:check|verify|validate|confirm)\b[^.!?;\n]{0,60}\b(?:works?|runs?|passes?|tests?|runtime|output|results?|installation|environment|version|script|program|code)\b/i.test(text) ||
    /(?:^|[。！？；，\n]|然后|然後|并且|並且|并|並|再)(?:请|請)?(?:实际|實際|真的)?(?:运行|運行|执行|執行|测试|測試|编译|編譯|安装|安裝)/u.test(text) ||
    /実際に実行|実行してください|テストしてください/u.test(text) ||
    inferExplicitRequestedCommands(text).length > 0 ||
    Boolean(inferAuthoritativeReadOnlyRoutine(goal))
  );
}

function isExplanatoryOnlyTask(goal = "") {
  const text = stripForbiddenLanguage(goal);
  const explanation = /\b(?:explain|describe|discuss|research|tutorial|documentation)\b|解释|解釋|说明|說明|説明|教えて/u.test(text.toLowerCase());
  // Code repair/review keeps its established verification contract. This
  // exception only prevents topic names and factual "does it run?" questions
  // from inventing a process-execution obligation for explanatory answers.
  const codeInspection = /\.(?:js|jsx|ts|tsx|mjs|cjs|py|rs|go|java|kt|swift|rb|php|cs|cpp|c|h|hpp|sh)\b|\b(?:source code|script|codebase|repository|code review)\b/i.test(text);
  return explanation && !codeInspection && !goalRequestsWorkspaceMutation(text) && !hasPositiveExecutionRequest(text);
}

function artifactSignalsWithoutDraftMentions(text = "") {
  // "Draft a letter" is an action; "the draft is ready" and quoted examples
  // are data. A bare ambiguous noun must not manufacture an artifact duty.
  const syntax = outputIntentSyntax(text);
  let boundaryCursor = 0, quoteCursor = 0, start = 0;
  const preamble = /^(?:(?:please|kindly|now|actually|quickly|briefly|just|first|next|finally)\s+|(?:can|could|would|will)\s+you\s+|(?:i|we)\s+(?:want|need|would\s+like)\s+you\s+to\s+|(?:you|we)\s+(?:must|should|can|could|need\s+to|have\s+to)\s+|(?:请|請|帮我|幫我|麻烦|麻煩)\s*)/iu;
  return text.replace(/\bdrafts?\b/giu, (word, index) => {
    while (boundaryCursor < syntax.boundaries.length && syntax.boundaries[boundaryCursor] < index) start = syntax.boundaries[boundaryCursor++] + 1;
    while (quoteCursor < syntax.quotes.length && syntax.quotes[quoteCursor].end <= index) quoteCursor++;
    const quote = syntax.quotes[quoteCursor];
    if (quote && quote.start < index && quote.end > index || index - start > 512) return " ".repeat(word.length);
    const after = text.slice(index + word.length, index + word.length + 80);
    if (/^\s+(?:is|are|was|were|has|have|had|seems?|looks?|remains?|needs?)\b|^\s+status\s*[:：]|^(?:\.[a-z0-9]|[/\\])/iu.test(after)) return " ".repeat(word.length);
    let lead = text.slice(start, index).split(/[,，]|\b(?:and|then|also)\b/iu).at(-1).trimStart();
    while (preamble.test(lead)) lead = lead.replace(preamble, "").trimStart();
    if (!lead.trim() && word.toLowerCase() === "draft") return word;
    const requestedNoun = /^(?:(?:give|provide|return|send|show|create|prepare|write|make|edit|revise|finish|complete|attach|upload)\s+(?:(?:me|us)\s+)?|(?:i|we)(?:'d|\s+would)?\s+(?:need|want|like)\s+|(?:need|want)\s+)(?:(?:a|an|the|one|some|new|short|brief|rough|initial|existing|revised|final)\s+)*$/iu;
    return requestedNoun.test(lead.trim() + " ") ? word : " ".repeat(word.length);
  });
}

const NO_FILE_CHANGES = /\bno\s+(?:file|workspace)\s+(?:changes|edits|modifications|writes)\b(?=\s*(?:$|[.!?。！？;；,，\n]))/giu;

function noFileChangeDirectives(text = "") {
  const syntax = outputIntentSyntax(text), indices = new Set();
  let boundaryCursor = 0, quoteCursor = 0, start = 0;
  for (const match of text.matchAll(NO_FILE_CHANGES)) {
    while (boundaryCursor < syntax.boundaries.length && syntax.boundaries[boundaryCursor] < match.index) start = syntax.boundaries[boundaryCursor++] + 1;
    while (quoteCursor < syntax.quotes.length && syntax.quotes[quoteCursor].end <= match.index) quoteCursor++;
    const quote = syntax.quotes[quoteCursor];
    if (quote && quote.start < match.index && quote.end > match.index || match.index - start > 256) continue;
    const lead = text.slice(start, match.index).split(/[,，]|\b(?:and|but|then|also)\b/iu).at(-1).trim();
    if (/^(?:(?:please|kindly|just)\s+)*(?:(?:i|we)\s+(?:want|need|require)\s+)?$/iu.test(lead ? lead + " " : "")) indices.add(match.index);
  }
  return indices;
}

function inferRequirementCategories(goal = "", taskProfile = "", acceptanceCriteria = []) {
  const positiveGoal = stripForbiddenLanguage(normalizeFileCreationIntent(withoutExplanatoryLiteralData(goal)));
  const executionGoal = textArtifactExecutionView(positiveGoal);
  const text = normalizedText(executionGoal);
  const artifactSignalText = artifactSignalsWithoutDraftMentions(text)
    .replace(
      /\b(?:clean(?:\s+up)?|remove|delete|clear|purge)\b[^.\n;]{0,120}\b(?:(?:disposable|generated|temporary|stale|test|build)\s+){0,4}(?:debris|caches?|byproducts?|outputs?|artifacts?|files?|directories?|folders?)\b/gi,
      ""
    )
    .replace(
      /\b(?:ignore|exclude|omit|skip|leave\s+out)\b[^.\n;]{0,160}\b(?:generated|temporary|stale|build|session)\b[^.\n;]{0,100}\b(?:outputs?|artifacts?|files?|directories?|folders?)\b/gi,
      ""
    )
    .replace(/\bfigure\s+out\b/gi, "");
  const mandatoryEvidenceText = artifactSignalText.replace(
    /[^.\n]{0,240}\b(?:as appropriate|if appropriate|when useful|where applicable)\b/gi,
    " "
  );
  const profile = String(taskProfile || "").toLowerCase();
  const categories = new Set(
    goalRequiresEvidence(positiveGoal, "") ? profileRequirementsForGoal(taskProfile, positiveGoal) : []
  );
  const explanatoryOnly = isExplanatoryOnlyTask(positiveGoal);
  if (explanatoryOnly) categories.delete("command");

  if (goalRequestsFileMutation(positiveGoal)) {
    categories.add("file");
  }
  const directCommandSignal =
    textHas(
      normalizedText(withoutFilePathMentions(executionGoal)),
      /\b(run|command|lint|typecheck|build|compile|install|npm|node|python|pytest|xelatex|latexmk|ffmpeg)\b|\btest(?:ing)?\s+(?:the|this|that|it|app|site|code|function|workflow|script|build)\b/
    ) || hasMakeCommandSignal(executionGoal) || inferExplicitRequestedCommands(executionGoal).length > 0 ||
    /运行|测试|编译|安装|実際に実行|実行してください|テストしてください/.test(withoutFilePathMentions(executionGoal));
  const validationSignal = textHas(text, /\b(check|verify|validate)\b/) || /检查|验证/.test(text);
  // A generic "verify outputs" reminder on a simple document/file request is
  // satisfied by the file + semantic evidence checks below. Requiring a shell
  // command as well makes permission-resumed writes repeat an already-successful
  // create. Substantive code validation still requires command evidence.
  if (!explanatoryOnly && (directCommandSignal || (validationSignal && codeProfileRequiresCommand(executionGoal)))) {
    categories.add("command");
  }
  if (goalRequestsTestExecution(executionGoal) || (goalRequiresSuccessfulCheck(executionGoal) && /\b(?:tests?|checks?|suite)\b|测试|測試|检查|檢查|テスト|検証|検査|チェック/iu.test(executionGoal))) {
    categories.add("test");
  }
  if (
    textHas(
      mandatoryEvidenceText,
      /\b(artifact|canvas|pdf|image|video|screenshot|plot|chart|figure|docx|archive|copy to|export|generated|generate|draft)\b|\b(?:album|book|paper|report|video)\s+cover\b|\bcover\s+(?:art|design|image)\b/
    ) || /输出|产物|图片|视频|截图|封面|生成/.test(mandatoryEvidenceText)
  ) {
    categories.add("artifact");
  }
  if (
    textHas(
      mandatoryEvidenceText,
      /\b(browser|chrome|chromium|cdp|devtools|playwright|selenium|web[- ]?(?:ui|page)|website|tab|composer|click|upload|attach|submit|form)\b/
    ) ||
    textHas(
      mandatoryEvidenceText,
      /\b(?:browse|navigate|open|refresh|visit)\b[^.\n;]{0,60}\b(?:page|site)\b|\b(?:page|site)\b[^.\n;]{0,60}\b(?:click|open|submit|upload)\b/
    ) ||
    textHas(
      mandatoryEvidenceText,
      /\btype\b[^.\n;]{0,80}\b(?:into|in)\b[^.\n;]{0,80}\b(?:field|input|box|form|page|site|browser|tab|composer)\b|\btype\s+(?:the\s+)?(?:text|value|password|query)\b[^.\n;]{0,80}\b(?:field|input|box|form|page|site|browser|tab|composer)\b/
    ) ||
    /浏览器|网页|页面|上传|提交|附件|资产库/.test(mandatoryEvidenceText)
  ) {
    categories.add("browser");
  }
  if (
    textHas(
      mandatoryEvidenceText,
      /\b(?:screenshot|visual|inspect image|open image|read_image|thumbnails?)\b|\bvisible\s+(?:browser|page|ui|window|image|artifact|result|output|render|preview|screen|thumbnails?)\b|\bsee\s+(?:the\s+)?(?:image|render|preview|page|screen|visual\s+result)\b/
    ) ||
    /截图|(?:可见|查看|目视)[^。；\n]{0,40}(?:图像|图片|页面|界面|窗口|渲染|预览|屏幕)|缩略图/.test(mandatoryEvidenceText)
  ) {
    categories.add("visual");
  }
  const explicitPublishAction = goalRequestsPublishAction(executionGoal);
  if (explicitPublishAction) {
    categories.add("publish");
  }

  if (isReadOnlyReadinessTask(goal)) {
    categories.delete("publish");
    categories.delete("browser");
    categories.delete("visual");
    categories.delete("git");
    const concreteArtifactOutput = inferExactOutputPaths(goal).some((item) =>
      /\.(?:pdf|docx|pptx|xlsx|png|jpe?g|webp|svg|mp4|mov|zip|7z)$/i.test(item)
    );
    if (!concreteArtifactOutput) categories.delete("artifact");
  }

  if (profile === "review") {
    return [...categories].filter((category) => ["command", "git"].includes(category));
  }

  return [...categories];
}

function inferForbiddenActions(goal = "") {
  const text = normalizeSoftLineWraps(goal);
  const forbidden = [];
  if (noFileChangeDirectives(text).size) forbidden.push("User forbids: modify files");
  const isAction = (value = "") =>
    /\b(use|open|click|browse|browser|upload|attach|submit|publish|deploy|run|execute|install|delete|remove|commit|push|call|api|alter|chang(?:e|ing)|edit(?:ing)?|fix(?:ing)?|modif(?:y|ying)|patch(?:ing)?|repair(?:ing)?|rewrit(?:e|ing)|send(?:ing)?|touch(?:ing)?|writ(?:e|ing))\b/i.test(
      value
    ) || /浏览器|网页|打开|点击|上传|提交|发布|部署|运行|执行|安装|删除|复制|移动|修改|编辑|修复|改写|写入|提交代码|推送|调用|API/.test(value);
  const patterns = [
    { re: /\b(do not|don't|dont|never|no need to)\s+([^.\n;]+)/gi, prefix: "User forbids" },
    // A sentence such as "without changing X, run tests and commit" starts a
    // positive instruction after the comma. Keep only the local without-clause.
    { re: /\bwithout\s+([^.,:\uFF1A\n;]+)/gi, prefix: "User forbids" },
    { re: /不要([^。\n；]+)/g, prefix: "User forbids" },
    { re: /禁止([^。\n；]+)/g, prefix: "User forbids" },
  ];
  for (const { re, prefix } of patterns) {
    for (const match of text.matchAll(re)) {
      const value = compact(match[2] || match[1], 160);
      if (isAction(value)) forbidden.push(`${prefix}: ${value}`);
    }
  }
  return unique(forbidden).slice(0, 8);
}

function inferRequiredToolCalls(goal = "") {
  const source = stripForbiddenLanguage(String(goal || ""));
  const knownTools = [
    "writing_specialist",
    "json_specialist",
    "read_image",
    "generate_image",
    "send_to_canvas",
    "start_long_job",
    "long_job_status",
  ];
  const required = [];
  for (const toolName of knownTools) {
    const index = source.indexOf(toolName);
    if (index < 0) continue;
    const window = source.slice(Math.max(0, index - 90), Math.min(source.length, index + toolName.length + 90));
    const strongToolInstruction =
      /\b(?:must|explicitly|again|call|invoke|require(?:d|s)?\s+(?:tool|call|use))\b/i.test(window) ||
      /必须(?:调用|使用)|必須(?:調用|使用)|明确(?:调用|使用)|明確(?:調用|使用)|再次(?:调用|使用)|调用|調用/.test(window);
    const specialistUseInstruction = /_specialist$/.test(toolName) && (/\buse\b/i.test(window) || /使用/.test(window));
    if (strongToolInstruction || specialistUseInstruction) {
      required.push(toolName);
    }
  }
  return unique(required).slice(0, 8);
}

function stripForbiddenLanguage(goal = "") {
  let source = maskChineseNoFileChangeClauses(normalizeSoftLineWraps(goal));
  // A directly named prohibition ends at its file list. Do not let the broad
  // negative-language fallback erase the next positive CJK/English clause.
  for (const clause of filePreservationClauses(source).filter(item => item.directProhibition).sort((a, b) => b.index - a.index)) {
    source = source.slice(0, clause.index) + source.slice(clause.index, clause.index + clause.length).replace(/[^\r\n]/g, " ") + source.slice(clause.index + clause.length);
  }
  // A filename dot does not end a negative directive. Mask the complete
  // unquoted clause while preserving a later independently positive sentence.
  const negativeSpans = [];
  const syntax = outputIntentSyntax(source);
  let boundaryCursor = 0, quoteCursor = 0, coveredUntil = 0;
  for (const match of source.matchAll(/\b(?:do not|don't|dont|must not|should not|never|no need to)\s+/gi)) {
    if (match.index < coveredUntil) continue;
    while (quoteCursor < syntax.quotes.length && syntax.quotes[quoteCursor].end <= match.index) quoteCursor++;
    const range = syntax.quotes[quoteCursor];
    if (range && range.start < match.index && range.end > match.index) { coveredUntil = range.end;continue; }
    while (boundaryCursor < syntax.boundaries.length && syntax.boundaries[boundaryCursor] < match.index) boundaryCursor++;
    coveredUntil = syntax.boundaries[boundaryCursor] ?? source.length;
    negativeSpans.push({ start: match.index, end: coveredUntil });
  }
  for (const span of negativeSpans.sort((left, right) => right.start - left.start)) {
    source = source.slice(0, span.start) + source.slice(span.start, span.end).replace(/[^\r\n]/g, " ") + source.slice(span.end);
  }
  const noFileChanges = noFileChangeDirectives(source);
  return source
    .replace(NO_FILE_CHANGES, (clause, index) => noFileChanges.has(index) ? " ".repeat(clause.length) : clause)
    .replace(
      /\b(?:create|attach|return|send|write|generate|produce)(?:\s*,?\s*(?:and|or)\s*(?:create|attach|return|send|write|generate|produce))*\s+no\s+(?:files?|attachments?|artifacts?)\b/gi,
      ""
    )
    .replace(/\bwithout\s+([^.,:\uFF1A\n;]+)/gi, "")
    .replace(/(?:不要|禁止|请勿|請勿)([^。\n；]+)/g, "");
}

function stripCompletedWorkNarration(goal = "") {
  const completedAction =
    "(?:completed?|finished|performed|applied|committed|repaired|fixed|rebuilt|rewrote|generated|created|updated|modified|patched|moved|relocated)";
  const priorActor =
    "(?:(?:the\\s+)?(?:prior|previous|earlier|last)\\s+(?:run|turn|attempt|session|agent|worker)|(?:it|this|that)\\s+(?:was|has\\s+been))";
  return String(goal || "")
    .replace(
      /\b(?:continue|resume)\s+(?:the\s+)?(?:same\s+)?(?:already\s+)?(?:completed|finished|verified|committed)\b[^.!?;；。！？\n]*/gi,
      (clause) =>
        /\b(?:and|but|then)\s+(?:append|build|convert|copy|create|delete|edit|fix|generate|implement|modify|move|patch|rebuild|refactor|regenerate|remove|rename|repair|replace|revise|rewrite|save|update|write)\b/i.test(
          clause
        )
          ? clause
          : ""
    )
    .replace(
      /\b(?:clean(?:\s+up)?|remove|delete|clear|purge)\b[^.!?;；。！？\n]{0,120}\b(?:disposable|generated|temporary|stale)\b[^.!?;；。！？\n]{0,100}\b(?:build\s+)?(?:outputs?|artifacts?|files?|directories?|folders?|caches?)\b/gi,
      ""
    )
    .replace(
      new RegExp(
        `\\b${priorActor}\\b[^.!?;；。！？\\n]{0,300}\\b${completedAction}\\b[^.!?;；。！？\\n]*`,
        "gi"
      ),
      ""
    )
    .replace(
      new RegExp(
        `\\b(?:already|previously|earlier)\\b[^.!?;；。！？\\n]{0,180}\\b${completedAction}\\b[^.!?;；。！？\\n]*`,
        "gi"
      ),
      ""
    );
}

function parseAgintiEvidenceScopeMatch(goal = "") {
  const matches = [
    ...String(goal || "").matchAll(/^AGINTI_EVIDENCE_SCOPE_JSON:\s*(\{[^\n]+\})\s*$/gm),
  ];
  for (const match of matches.reverse()) {
    try {
      const payload = JSON.parse(match[1]);
      if (payload && typeof payload === "object") {
        return {
          line: String(match[0] || "").trim(),
          payload,
        };
      }
    } catch {
      // A compacted or malformed older scope line must not hide a later valid
      // host-owned scope record.
    }
  }
  return null;
}

function parseAgintiEvidenceScope(goal = "") {
  return parseAgintiEvidenceScopeMatch(goal)?.payload || null;
}

export function agintiEvidenceScopeLine(goal = "") {
  return parseAgintiEvidenceScopeMatch(goal)?.line || "";
}

export function hasAgintiEvidenceScope(goal = "") {
  return Boolean(parseAgintiEvidenceScope(goal));
}

function exactTaskPacket(goal = "") {
  const source = String(goal || "");
  const matches = [
    ...source.matchAll(/(?:^|\n)\s*(?:Exact task packet|Task packet):\s*/giu),
  ];
  for (const match of matches.reverse()) {
    const packet = firstJsonObject(source.slice((match.index || 0) + match[0].length));
    if (
      packet &&
      typeof packet === "object" &&
      /^labcanvas-agent-task-v\d+$/iu.test(String(packet.schema || ""))
    ) {
      return packet;
    }
  }
  return null;
}

function sameFilesystemPath(left = "", right = "") {
  const leftValue = String(left || "").trim();
  const rightValue = String(right || "").trim();
  if (!leftValue || !rightValue) return false;
  return path.resolve(leftValue) === path.resolve(rightValue);
}

function exactTaskScopedPath(value = "", artifactRoot = "") {
  const rawValue = String(value || "").trim();
  const rawRoot = String(artifactRoot || "").trim();
  if (!rawValue || !rawRoot) return "";
  const resolvedRoot = path.resolve(rawRoot);
  const resolvedValue = path.isAbsolute(rawValue)
    ? path.resolve(rawValue)
    : path.resolve(resolvedRoot, rawValue);
  const relative = path.relative(resolvedRoot, resolvedValue);
  if (relative === "" || (!relative.startsWith("..") && !path.isAbsolute(relative))) {
    return resolvedValue;
  }
  return "";
}

function scopedTaskPacketContract(goal = "") {
  const scope = parseAgintiEvidenceScope(goal);
  const artifactRoot = String(scope?.artifact_root || "").trim();
  if (String(scope?.mode || "").trim().toLowerCase() !== "task" || !artifactRoot) {
    return { exactOutputPaths: [], repairRequirements: [], qualityIssues: [] };
  }
  const packet = exactTaskPacket(goal);
  if (!packet || packet.repair_packet_focused !== true) {
    return { exactOutputPaths: [], repairRequirements: [], qualityIssues: [] };
  }
  const packetRoots = [
    packet.artifact_dir,
    packet.worker_retry_context?.artifact_dir,
  ]
    .map((item) => String(item || "").trim())
    .filter(Boolean);
  if (packetRoots.length && packetRoots.some((item) => !sameFilesystemPath(item, artifactRoot))) {
    return { exactOutputPaths: [], repairRequirements: [], qualityIssues: [] };
  }

  const exactOutputPaths = [];
  const qualityIssues = [];
  for (const rejection of Array.isArray(packet.pdf_quality_rejections)
    ? packet.pdf_quality_rejections
    : []) {
    const scopedPath = exactTaskScopedPath(rejection?.path, artifactRoot);
    if (!scopedPath) continue;
    exactOutputPaths.push(scopedPath);
    qualityIssues.push(
      ...(Array.isArray(rejection?.issues) ? rejection.issues : [])
        .map((item) => compact(item, 180))
        .filter(Boolean)
    );
  }
  const repairRequirements = (Array.isArray(packet.coverage_followup?.missing)
    ? packet.coverage_followup.missing
    : [])
    .map((item) => compact(item?.requirement || "", 240))
    .filter(Boolean);
  return {
    exactOutputPaths: uniquePathList(exactOutputPaths, 16),
    repairRequirements: uniqueLimited(repairRequirements, 8),
    qualityIssues: uniqueLimited(qualityIssues, 12),
  };
}

export function isResponseOnlyEvidenceScope(goal = "") {
  const payload = parseAgintiEvidenceScope(goal);
  if (!payload) return false;
  const mode = String(payload.mode || "").trim().toLowerCase();
  return ["chat-response", "host-managed-response", "plan-response", "read-only-answer"].includes(mode);
}

function responseOnlyScopeHasFreshEvidenceManifest(goal = "") {
  const payload = parseAgintiEvidenceScope(goal);
  if (!payload || typeof payload !== "object") return false;
  const manifestCandidates = [
    payload.evidenceManifest,
    payload.evidence_manifest,
    payload.freshEvidenceManifest,
    payload.fresh_evidence_manifest,
    payload.sourceManifest,
    payload.source_manifest,
    payload.manifestDigest,
    payload.manifest_digest,
    payload.evidenceDigest,
    payload.evidence_digest,
    payload.sourceDigest,
    payload.source_digest,
  ];
  return manifestCandidates.some((item) => {
    if (typeof item === "string") return item.trim().length >= 12;
    if (item && typeof item === "object") return Object.keys(item).length > 0;
    return Array.isArray(item) && item.length > 0;
  });
}

function sourceFreeResponseHasEvidence(ledger = {}) {
  if (!ledger || typeof ledger !== "object") return false;
  if (Number(ledger.itemCount || 0) > 0) return true;
  if (Array.isArray(ledger.items) && ledger.items.some((item) => item?.verified !== false)) return true;
  if (Array.isArray(ledger.categories) && ledger.categories.length > 0) return true;
  return false;
}

function sourceFreeClaimSegments(text = "") {
  const protectedAbbreviations = String(text || "").replace(
    /\b(?:e\.g|i\.e|et\s+al)\./giu,
    (match) => match.replace(/\./g, "\uE000")
  );
  return protectedAbbreviations
    .split(/(?:[\n\r]+|(?<=[.!?。！？;；]))/u)
    .map((item) => item.replace(/\uE000/g, ".").trim())
    .filter(Boolean);
}

function sourceFreeClaimSegmentHasExplicitUnverifiedFraming(text = "") {
  const value = String(text || "");
  const admitsNoEvidence =
    /\b(?:unverified|not\s+verified|cannot\s+verify|can't\s+verify|could\s+not\s+verify|no\s+(?:fresh\s+)?(?:evidence|sources?|manifest)|without\s+(?:fresh\s+)?(?:evidence|sources?|manifest))\b/iu.test(
      value
    ) ||
    /(?:没有|沒有|无|無|缺少|未获得|未取得|未取得到)(?:新鲜|新鮮|当前|當前|本次|新的)?(?:证据|證據|来源|來源|资料|資料|文献|文獻|检索|檢索|材料)/u.test(
      value
    ) ||
    /(?:无法|無法|不能|未能|没法|沒法)(?:在本次|从本次|從本次)?(?:验证|驗證|核实|核實|证实|證實|确认|確認|证明|證明|支持)/u.test(
      value
    ) ||
    /(?:未经|未經)(?:本机|本機|本轮|本輪|本次|当前|當前|外部)?(?:验证|驗證|核实|核實|证实|證實|确认|確認|检索|檢索)/u.test(
      value
    ) ||
    /(?:証拠|出典|根拠|資料|ソース)(?:が)?(?:ない|ありません|不足)|(?:検証|確認|裏付け)(?:できない|されていない|できません)|未検証/u.test(
      value
    );
  const framesAsHypothesis =
    /\b(?:hypothesis|hypotheses|speculative|speculation|not\s+(?:a\s+)?(?:verified|evidence-backed|source-backed)\s+claim)\b/iu.test(
      value
    ) ||
    /(?:假设|假說|推测|推測|猜测|猜測|臆测|臆測|未验证|未經驗證|未经验证|未核实|未核實)/u.test(
      value
    ) ||
    /(?:仮説|推測|憶測|未検証|未確認)/u.test(value);
  return admitsNoEvidence && framesAsHypothesis;
}

function sourceFreeClaimSegmentIsExplicitSpeculation(text = "") {
  const value = String(text || "").trim();
  if (!value) return false;
  const attributedForecast =
    /\b(?:the|this|a|an)\s+(?:report|paper|study|article|source|dataset|trial|company|government|analyst|author)s?\s+(?:forecast|forecasted|predict|predicts|predicted|project|projects|projected|expect|expects|expected|estimate|estimates|estimated|say|says|said|state|states|stated|claim|claims|claimed|indicate|indicates|indicated|suggest|suggests|suggested)\b/iu.test(
      value
    ) ||
    /(?:报告|報告|论文|論文|研究|文章|来源|來源|数据集|資料集|公司|政府|分析师|分析師|作者)[^。！？；\n]{0,28}(?:预测|預測|预计|預計|推测|推測|估计|估計)/u.test(
      value
    ) ||
    /(?:報告|論文|研究|記事|出典|データセット|企業|政府|アナリスト|著者)[^。！？；\n]{0,28}(?:予測|予想|推定|見込)/u.test(
      value
    );
  if (attributedForecast) return false;
  return (
    /(?:^|[.!?;]\s*)(?:(?:this|the\s+following)\s+is\s+|(?:my|our|a)\s+)?(?:working\s+|high[-\s]?risk\s+|falsifiable\s+|speculative\s+)?(?:hypothesis|prediction|forecast|speculation|inference)\s*[:：-]/iu.test(
      value
    ) ||
    /\b(?:i|we)\s+(?:hypothesi[sz]e|predict|speculate|infer|would\s+test\s+the\s+hypothesis)\b/iu.test(
      value
    ) ||
    /(?:^|[。！？；]\s*)(?:(?:这是|這是|以下是|这里是|這裡是|我的|我们的|我們的|本回答的)\s*)?(?:(?:工作|高风险|高風險|可证伪|可證偽|推断|推斷)\s*)?(?:假设|假說|预测|預測|推测|推測|猜测|猜測)\s*[:：]/u.test(
      value
    ) ||
    /(?:一个|一個|一种|一種|一项|一項)\s*(?:(?:未经|未經)(?:本机|本機|本轮|本輪|本次|当前|當前|外部)?(?:验证|驗證|核实|核實|证实|證實|确认|確認)的?\s*)?(?:(?:原创|原創|工作|高风险|高風險|可证伪|可證偽|灵感|靈感|推断|推斷)\s*)?(?:假设|假說|预测|預測|推测|推測|猜测|猜測)\s*[:：，,]/u.test(
      value
    ) ||
    /(?:我|我们|我們)(?:的)?(?:假设|假說|预测|預測|推测|推測|猜测|猜測|认为|認為)[：:]?/u.test(
      value
    ) ||
    /(?:^|[。！？；]\s*)(?:(?:これは|以下は|私の|私たちの)\s*)?(?:(?:作業|高リスク|反証可能な|推論)\s*)?(?:仮説|予測|予想|推測|憶測)\s*[:：]/u.test(
      value
    ) ||
    /(?:私|私たち)(?:は|の)?(?:仮説|予測|予想|推測|と考える)/u.test(value)
  );
}

function sourceFreeClaimSegmentOnlyProposesExperiment(text = "") {
  const value = String(text || "").trim();
  if (!value) return false;
  const proposesExperiment =
    /\b(?:next\s+step|proposed?\s+(?:test|experiment|protocol)|experiment(?:al)?\s+(?:plan|design|protocol)|could|can|would|should|plan\s+to)\b[^.!?;\n]{0,180}\b(?:test|experiment|control|protocol|measure|record|compare|collect|sample|validate|falsif)/iu.test(
      value
    ) ||
    /(?:具体做法|下一步|建议|建議|可以|可先|可将|可將|计划|計劃|拟|擬|设计|設計|方案|实验计划|實驗計劃)[^。！？；\n]{0,180}(?:实验|實驗|对照|對照|测试|測試|测量|測量|记录|記錄|比较|比較|采集|採集|验证|驗證|证伪|證偽|分组|分組)/u.test(
      value
    ) ||
    /(?:次のステップ|提案|実験計画|実験設計|プロトコル|まず)[^。！？；\n]{0,180}(?:実験|対照|試験|測定|記録|比較|収集|検証|反証)/u.test(
      value
    );
  if (!proposesExperiment) return false;
  const claimsObservedResult =
    /\b(?:we|researchers?|the\s+(?:study|experiment|results?|data))\s+(?:already\s+)?(?:found|showed|demonstrated|proved|confirmed|validated|achieved|improved|outperformed|observed|measured)\b/iu.test(
      value
    ) ||
    /(?:研究|实验|實驗|结果|結果|数据|數據|我们|我們|团队|團隊)[^。！？；\n]{0,50}(?:已经|已經|已|发现|發現|显示|顯示|表明|证明|證明|证实|證實|确认|確認|验证了|驗證了|观察到|觀察到|达到|達到|提高了|提升了)/u.test(
      value
    ) ||
    /(?:研究|実験|結果|データ|私たち|チーム)[^。！？；\n]{0,50}(?:すでに|発見|示した|証明|確認|検証済み|観察した|達成|改善した)/u.test(
      value
    );
  return !claimsObservedResult;
}

function sourceFreeRequestExplicitlyAsksForSpeculation(goal = "") {
  const value = String(goal || "");
  return (
    /\b(?:ask|asks|asked|include|provide|write|give|create|make|state|add|need|needs|require|requires|request|requests|requested)\b[^.!?;\n]{0,100}\b(?:falsifiable\s+|high[-\s]?risk\s+|working\s+)?(?:hypothesis|prediction|forecast|speculation)\b/iu.test(
      value
    ) ||
    /(?:请|請|要求|需要|加入|包括|包含|提供|给出|給出|写出|寫出|生成|提出)[^。！？；\n]{0,80}(?:可证伪|可證偽|高风险|高風險|工作)?(?:假设|假說|预测|預測|推测|推測)/u.test(
      value
    ) ||
    /(?:求める|必要|含める|追加|提供|作成|提示|予測して)[^。！？；\n]{0,80}(?:反証可能な|高リスク|作業)?(?:仮説|予測|予想|推測)/u.test(
      value
    )
  );
}

function sourceFreeRequestRequiresNamedEvidenceGrounding(goal = "") {
  const payload = parseAgintiEvidenceScope(goal);
  const request = String(payload?.request || "").trim();
  if (!request) return false;
  return (
    /\b(?:research|evidence|source-grounded|literature|paper|publication|study|inspiration|state\s+of\s+the\s+art|new\s+advances?|frontier)\b/iu.test(
      request
    ) ||
    /(?:研究|调研|調研|证据|證據|来源|來源|文献|文獻|论文|論文|灵感|靈感|新进展|新進展|前沿|同行)/u.test(
      request
    ) ||
    /(?:研究|調査|証拠|出典|文献|論文|着想|ひらめき|新展開|最前線)/u.test(request)
  );
}

function sourceFreeClaimSegmentDeniesVerification(text = "") {
  const value = String(text || "");
  return (
    /\b(?:cannot|can't|could\s+not|do\s+not|don't|unable\s+to|not\s+able\s+to|no\s+(?:fresh\s+)?(?:evidence|source|manifest)\s+to|without\s+(?:fresh\s+)?(?:evidence|sources?|manifest),?\s+(?:i\s+)?(?:cannot|can't|could\s+not)?)\b[^.!?;。！？；\n]{0,140}\b(?:verify|confirm|substantiate|support|validate|prove|claim)\b/iu.test(
      value
    ) ||
    /(?:无法|無法|不能|未能|没法|沒法|不应|不應|不能够|不能夠|没有证据|沒有證據|无证据|無證據)[^。！？；\n]{0,80}(?:验证|驗證|核实|核實|证实|證實|确认|確認|证明|證明|支持|声称|聲稱|断言|斷言)/u.test(
      value
    ) ||
    /(?:検証|確認|裏付け|断言|主張)(?:できない|できません|されていない)|(?:証拠|出典|根拠)(?:が)?(?:ない|ありません)[^。！？；\n]{0,60}(?:検証|確認|主張|断言)/u.test(
      value
    )
  );
}

function sourceFreeClaimSegmentOnlyMentionsCandidateForecast(text = "") {
  const value = String(text || "");
  if (!value.trim()) return false;
  const reportsCandidateContent =
    /\b(?:candidate|submitted|provided)\s+(?:result|response|answer|output|text|content)\b[^.!?;\n]{0,120}\b(?:contains?|includes?|covers?|mentions?|discusses?|describes?|labels?|frames?)\b[^.!?;\n]{0,100}\b(?:prediction|forecast|projection|hypothesis|speculation)\b/iu.test(
      value
    ) ||
    /(?:候选|候選|提交的|所给|所給|该|該)(?:结果|結果|回答|响应|響應|输出|輸出|文本|内容|內容)[^。！？；\n]{0,120}(?:包含|包括|覆盖|覆蓋|提到|提及|讨论|討論|描述|列出|标注|標註)[^。！？；\n]{0,100}(?:预测|預測|预期|預期|推测|推測|假设|假說)/u.test(
      value
    ) ||
    /(?:候補|提出された|与えられた)(?:結果|回答|応答|出力|文章|内容)[^。！？；\n]{0,120}(?:(?:含む|含んで|取り上げ|言及|説明|記載)[^。！？；\n]{0,100}(?:予測|予想|見込み|仮説|推測)|(?:予測|予想|見込み|仮説|推測)[^。！？；\n]{0,100}(?:を)?(?:含む|含んで|取り上げ|言及|説明|記載))/u.test(
      value
    );
  if (!reportsCandidateContent) return false;
  const assertsForecastDetails =
    /\b(?:19|20)\d{2}\b|\b(?:next|coming)\s+(?:year|years|decade)\b|\b(?:will|would|shall|projected\s+to|expected\s+to)\b|\b\d+(?:\.\d+)?\s*%/iu.test(
      value
    ) ||
    /(?<!\d)(?:19|20)\d{2}(?!\d)\s*年|(?:未来|今后|今後|年内|年內|年前|年底|年末)[^。！？；\n]{0,50}(?:将|將|会|會|达到|達到|增长|增長|下降|上线|上線|成为|成為)|(?:将|將|会|會)[^。！？；\n]{0,50}(?:达到|達到|增长|增長|下降|上线|上線|成为|成為)/u.test(
      value
    ) ||
    /(?<!\d)(?:19|20)\d{2}(?!\d)\s*年|(?:将来|今後|年内|年末|までに)[^。！？；\n]{0,50}(?:なる|増加|減少|達する|実現|公開|発売)|(?:なる|増加|減少|達する|実現|公開|発売)(?:見込み|予測|予想)/u.test(
      value
    );
  return !assertsForecastDetails;
}

function sourceFreeClaimSegmentOnlyClarifiesAmbiguousInput(text = "") {
  const value = String(text || "");
  if (!value.trim()) return false;
  const namesInput =
    /\b(?:bare\s+)?(?:input|message|number|digits?|string|code|identifier|meaning|context)\b/iu.test(value) ||
    /(?:这串|這串|这个|這個|该|該)?(?:输入|輸入|消息|訊息|信息|数字|數字|编号|編號|验证码|驗證碼|字符串|字串|代码|代碼|含义|含義|意思|上下文|误发|誤發)/u.test(value) ||
    /(?:入力|メッセージ|数字|番号|コード|識別子|意味|文脈|誤送信)/u.test(value);
  const framesInterpretations =
    /\b(?:may|might|could|possibly)\s+(?:mean|refer\s+to|be)|\b(?:cannot|can't|could\s+not|unable\s+to)\s+(?:safely\s+)?(?:infer|interpret|determine)|\bambiguous\b/iu.test(
      value
    ) ||
    /\b(?:(?:without|lacks?|missing|insufficient)\s+(?:enough\s+)?context|not\s+enough\s+(?:context\s+)?to\s+(?:infer|interpret|determine|predict)|insufficient\s+(?:context\s+)?to\s+(?:infer|interpret|determine|predict))\b/iu.test(
      value
    ) ||
    /(?:可能(?:是|指|表示)|也可能|或许|或許|无法|無法|不能|不确定|不確定|不清楚|不知道)[^。！？；\n]{0,60}(?:含义|含義|意思|指什么|指什麼|上下文|编号|編號|日期|金额|金額|误发|誤發)/u.test(
      value
    ) ||
    /(?:缺少|没有|沒有|上下文不足|信息不足|資訊不足)[^。！？；\n]{0,50}(?:上下文|语境|語境|信息|資訊|含义|含義|意思|意图|意圖|任务|任務|请求|請求|预测|預測|推断|推斷|判断|判斷)/u.test(
      value
    ) ||
    /(?:かもしれない|可能性|判断できない|特定できない|曖昧)[^。！？；\n]{0,60}(?:意味|文脈|番号|日付|金額|誤送信)/u.test(
      value
    ) ||
    /(?:文脈|情報)(?:が)?(?:ない|不足|欠けている)[^。！？；\n]{0,50}(?:意味|意図|依頼|タスク|予測|推測|判断)/u.test(
      value
    );
  if (!namesInput || !framesInterpretations) return false;
  const assertsExternalOutcome =
    /\b(?:paper|study|article|report|dataset|trial|company|market|demand|revenue|sales)\b[^.!?;。！？；\n]{0,100}\b(?:published|released|validated|verified|forecast|predict|project|will|expected\s+to)\b/iu.test(
      value
    ) ||
    /(?:论文|論文|研究|报告|報告|数据集|資料集|公司|市场|市場|需求|营收|營收|销售|銷售)[^。！？；\n]{0,80}(?:发表|發表|发布|發布|验证|驗證|预测|預測|预计|預計|将|將|会|會)/u.test(
      value
    ) ||
    /(?:論文|研究|報告|データセット|企業|市場|需要|売上)[^。！？；\n]{0,80}(?:発表|公開|検証|予測|予想|見込み)/u.test(
      value
    );
  return !assertsExternalOutcome;
}

function sourceFreeClaimSegmentOnlyNegatesForecast(text = "") {
  const value = String(text || "");
  if (!value.trim()) return false;
  const withoutNegation = value
    .replace(
      /\b(?:no|not\s+(?:a|an|the)?|without|does\s+not|doesn't|is\s+not|isn't)\s+(?:external\s+)?(?:forecast|prediction|projection|predictive\s+claim)s?\b/giu,
      " "
    )
    .replace(
      /(?:不是|並非|并非|没有|沒有|无|無|不作|不做|不使用|无需|無需|不需要)[^\s，,。！？；;但而]{0,12}?(?:预测|預測|预计|預計|推测|推測|预言|預言)/gu,
      " "
    )
    .replace(
      /\b(?:do\s+not|don't|must\s+not|never)\s+(?:invent|fabricate|make\s+up)\s+(?:any\s+)?(?:(?:revenue|income|market|demand)\s+)?(?:forecasts?|predictions?|projections?)\b/giu,
      " "
    )
    .replace(
      /(?:不|不要|不得|禁止)(?:编造|編造|虚构|虛構|捏造|杜撰)(?:任何)?(?:营收|營收|收入|市场|市場|需求)?(?:预测|預測|预计|預計|推测|推測)/gu,
      " "
    )
    .replace(
      /(?:予測|予想|推測|見込み)(?:ではない|ではありません|しない|不要|なし)/gu,
      " "
    );
  if (withoutNegation === value) return false;
  return !sourceFreeExternalClaimCategoriesForSegment(withoutNegation).includes("forecast");
}

function sourceFreeClaimSegmentOnlyDescribesTaskIntent(text = "") {
  const value = String(text || "");
  if (!value.trim()) return false;
  const taskContext =
    /\b(?:user|request|task|worker|agent|router?|workflow|routine|instruction)\b/iu.test(value) ||
    /(?:用户|用戶|请求|請求|任务|任務|工作流|流程|代理|路由|指令)/u.test(value) ||
    /(?:ユーザー|依頼|要求|タスク|ワーカー|エージェント|ルート|手順|指示)/u.test(value);
  const describesAssignment =
    /\b(?:asks?|requested?|requires?|needs?|routes?|classif(?:y|ies|ied)|should|must|is\s+expected\s+to)\b/iu.test(value) ||
    /(?:要求|请求|請求|需要|应当|應當|应该|應該|路由|分类|分類|交给|交給|由[^。！？；\n]{0,30}(?:处理|處理|执行|執行)|预计由|預計由)/u.test(value) ||
    /(?:依頼|要求|必要|ルーティング|分類|処理すべき|実行すべき|担当する見込み)/u.test(value);
  if (!taskContext || !describesAssignment) return false;
  const assertsExternalOutcome =
    /\b(?:19|20)\d{2}\b|\b(?:next|coming|future)\s+(?:year|years|decade)\b|\b(?:market|demand|revenue|sales|accuracy|latency|throughput)\b[^.!?;\n]{0,80}\b(?:will|would|expected\s+to|forecast|predict|project|grow|increase|decrease|reach|decline)\b|\b\d+(?:\.\d+)?\s*%/iu.test(value) ||
    /(?<!\d)(?:19|20)\d{2}(?!\d)\s*年|(?:未来|今后|今後|年内|年內|年前|年底|年末)[^。！？；\n]{0,50}(?:将|將|会|會|达到|達到|增长|增長|下降|上线|上線|成为|成為)|(?:市场|市場|需求|营收|營收|销售|銷售|准确率|準確率|延迟|延遲)[^。！？；\n]{0,80}(?:预计|預計|预测|預測|增长|增長|下降|达到|達到)/u.test(value) ||
    /(?<!\d)(?:19|20)\d{2}(?!\d)\s*年|(?:将来|今後|年内|年末|までに)[^。！？；\n]{0,50}(?:なる|増加|減少|達する|実現|公開|発売)|(?:市場|需要|売上|精度|遅延)[^。！？；\n]{0,80}(?:予測|予想|増加|減少|達する)/u.test(value);
  return !assertsExternalOutcome;
}

function sourceFreeExternalClaimCategoriesForSegment(
  text = "",
  { requireNamedEvidenceGrounding = false } = {}
) {
  // Remove only negated verification phrases; reassess the remaining clause
  // so a real evidence claim beside a disclaimer still requires a source.
  const value = String(text || "")
    .replace(/(?:尚未|未经|未經|未|待)(?:被|得到|经过|經過)?(?:验证|驗證|核实|核實|证实|證實|确认|確認|证明|證明)/gu, " ")
    .replace(/(?:不再|不必|无需|無需|无须|無須)[^\s，,。！？；;但而]{0,12}?(?:验证|驗證|核实|核實|证实|證實|确认|確認|证明|證明)/gu, " ");
  if (!value.trim()) return [];
  const categories = [];
  const add = (category, pattern) => {
    pattern.lastIndex = 0;
    if (pattern.test(value)) categories.push(category);
  };
  add(
    "publication",
    /\b(?:paper|study|article|preprint|publication|manuscript|dataset|trial|journal|conference|arxiv|doi|nature|science|cell)\b[^.!?;。！？；\n]{0,140}\b(?:published|appeared|released|accepted|reported|found|showed|demonstrated|validated)\b|\b(?:published|accepted|released)\b[^.!?;。！？；\n]{0,80}\b(?:paper|study|article|preprint|publication|manuscript|dataset|trial|journal|conference|arxiv|doi|nature|science|cell)\b|(?:Nature|Science|Cell|子刊|期刊|论文|論文|预印本|預印本|文章|研究|数据集|資料集|データセット|論文|研究|プレプリント|ジャーナル)[^.!?;。！？；\n]{0,80}(?:发表|發表|刊登|出版|公开|公開|收录|收録|发布|發布|掲載|発表|公開|出版)|(?:发表|發表|刊登|出版|公开|公開|收录|收録|发布|發布|掲載|発表|公開|出版)[^.!?;。！？；\n]{0,80}(?:Nature|Science|Cell|子刊|期刊|论文|論文|预印本|預印本|文章|研究|数据集|資料集|データセット|論文|研究|プレプリント|ジャーナル)/iu
  );
  add(
    "year",
    /\b(?:published|released|announced|accepted|reported|validated|verified|evaluated|benchmarked|forecast(?:ed)?|projected|predicted)\b[^.!?;。！？；\n]{0,100}\b(?:19|20)\d{2}\b|\b(?:19|20)\d{2}\b[^.!?;。！？；\n]{0,100}\b(?:publication|paper|study|article|benchmark|forecast|projection|dataset|trial|validation|release)\b|(?<!\d)(?:19|20)\d{2}(?!\d)\s*年?[^.!?;。！？；\n]{0,80}(?:Nature|Science|Cell|子刊|期刊|论文|論文|预印本|預印本|文章|研究|发表|發表|发布|發布|预测|預測|预计|預計|验证|驗證|基准|基準|指标|指標|論文|研究|発表|公開|掲載|予測|検証|ベンチマーク)|(?:Nature|Science|Cell|子刊|期刊|论文|論文|预印本|預印本|文章|研究|发表|發表|发布|發布|预测|預測|预计|預計|验证|驗證|基准|基準|指标|指標|論文|研究|発表|公開|掲載|予測|検証|ベンチマーク)[^.!?;。！？；\n]{0,80}(?<!\d)(?:19|20)\d{2}(?!\d)\s*年?/iu
  );
  add(
    "validation",
    /\b(?:validated|verified|proven|confirmed|replicated|peer-reviewed|source-backed|evidence-backed|grounded\s+in\s+(?:sources?|evidence)|the\s+evidence\s+(?:shows|confirms|validates|proves))\b|(?:已有|已经|已經|已经有|已經有|已|初步|经过|經過|得到|获得|獲得)[^。！？；\n]{0,20}(?:验证|驗證|核实|核實|证实|證實|确认|確認|证明|證明)|(?:验证|驗證|核实|核實|证实|證實|确认|確認|证明|證明)(?:通过|通過|完成|成功|结果|結果)|(?:検証済み|確認済み|実証済み|裏付けられた|査読済み)/iu
  );
  add(
    "forecast",
    /\b(?:forecast|forecasted|predict(?:s|ed|ion)?|projected|projection|expected\s+to|will\s+(?:reach|increase|decrease|grow|decline|outperform|underperform)|cagr)\b|\b(?:report|study|source|model|forecast|analysis|analyst)\s+projects\b|(?:预测|預測|预计|預計|估计|估計|推算|推測|到\s*(?:19|20)\d{2}(?!\d)\s*(?:年(?:底|末)?(?:前|之前)?|底|末|前|之前)|(?<!\d)(?:19|20)\d{2}(?!\d)\s*(?:年(?:底|末)?(?:前|之前)?|底|末|前|之前)[^。！？；\n]{0,40}(?:将|將|会|會|预计|預計|预测|預測))|(?:予測|予想|見込み|推定|年末まで|までに)/iu
  );
  add(
    "benchmark_or_metric",
    /\b(?:benchmark(?:ed|s)?|metric|score|accuracy|precision|recall|f1|auc|bleu|rouge|latency|throughput|validated\s+on|evaluated\s+on)\b[^.!?;。！？；\n]{0,100}\b\d[\d,.]*(?:\s*(?:%|percent|cases?|subjects?|participants?|patients?|samples?|records?|tokens?\/s|requests?\/s|ms|seconds?|x))?\b|\b\d[\d,.]*(?:\.\d+)?\s*(?:%|percent|cases?|subjects?|participants?|patients?|samples?|records?|benchmarks?|tokens?\/s|requests?\/s|ms|seconds?)\b[^.!?;。！？；\n]{0,100}\b(?:accuracy|validated|verified|benchmark|forecast|prediction|projection|reliable|better|improved|increase|decrease)\b|(?:响应延迟|響應延遲|响应时间|響應時間|延迟|延遲|准确率|準確率|精度|召回|吞吐|基准|基準|指标|指標|分数|分數|反応遅延|レイテンシ|精度|ベンチマーク|指標|スコア)[^。！？；\n]{0,60}\d[\d,.]*(?:\s*(?:%|％|ms|毫秒|秒|例|个|個|件|倍|x))?|\d[\d,.]*(?:\.\d+)?\s*(?:%|％|ms|毫秒|秒|例|个|個|件|倍|x)[^。！？；\n]{0,60}(?:响应延迟|響應延遲|响应时间|響應時間|延迟|延遲|准确率|準確率|精度|召回|吞吐|基准|基準|指标|指標|分数|分數|反応遅延|レイテンシ|精度|ベンチマーク|指標|スコア)/iu
  );
  add(
    "external_evidence",
    /\b(?:according\s+to|as\s+reported\s+by|sources?\s+(?:show|say|indicate|confirm|report)|cit(?:e|ation|ed)|doi\s*[:/]|arxiv\s*[:/]|the\s+(?:paper|study|source|evidence)\s+(?:shows|states|reports|confirms|validates))\b|(?:根据|根據|据|據|来源|來源|资料|資料|证据|證據|文献|文獻|论文|論文|引用)[^。！？；\n]{0,50}(?:显示|顯示|表明|指出|报道|報道|证明|證明|验证|驗證|确认|確認)|(?:によると|出典|証拠|根拠|引用|論文|研究)[^。！？；\n]{0,50}(?:示す|示した|報告|確認|検証)/iu
  );
  if (requireNamedEvidenceGrounding) {
    add(
      "named_source_evidence",
      /(?:\b(?:Nature(?:\s+[A-Z][A-Za-z-]+){0,4}|Science(?:\s+[A-Z][A-Za-z-]+){0,4}|Cell(?:\s+[A-Z][A-Za-z-]+){0,4}|[A-Z][A-Za-z&-]+(?:\s+[A-Z][A-Za-z&-]+){0,5}\s+(?:Journal|Review|Proceedings))\b[^.!?;。！？；\n]{0,180}\b(?:provid(?:e|es|ed)\s+(?:(?:the|first|indirect|direct|initial|supporting)\s+){0,4}evidence|show(?:s|ed)?|demonstrat(?:e|es|ed)|support(?:s|ed)?|report(?:s|ed)?|find(?:s|ings)?|establish(?:es|ed)?)\b)|(?:\b[A-Z][A-Za-z'’-]{1,40}(?:\s+(?:et\s+al\.?|and\s+[A-Z][A-Za-z'’-]{1,40}))?\s*\((?:19|20)\d{2}[a-z]?\)[^.!?;。！？；\n]{0,120}\b(?:report(?:s|ed)?|find(?:s|ings)?|found|show(?:s|ed)?|demonstrat(?:e|es|ed)|prov(?:e|es|ed)|validat(?:e|es|ed)|confirm(?:s|ed)?|observ(?:e|es|ed)|identif(?:y|ies|ied)|conclud(?:e|es|ed)|suggest(?:s|ed)?|establish(?:es|ed)?|propos(?:e|es|ed))\b)|(?:[\p{Script=Han}]{1,12}(?:等(?:人)?|团队|團隊)(?:\s*[（(](?:19|20)\d{2}[a-z]?[）)])?[^。！？；\n]{0,100}(?:报道|報道|指出|显示|顯示|表明|发现|發現|证明|證明|验证|驗證|证实|證實|确认|確認|观察|觀察|提出|建立))|(?:[\p{Script=Han}\p{Script=Katakana}\p{Script=Hiragana}]{1,20}ら(?:\s*[（(](?:19|20)\d{2}[a-z]?年?[）)])?[^。！？；\n]{0,100}(?:報告|示す|示した|発見|証明|実証|検証|確認|観察|提案|確立))|(?:《[^》\n]{2,100}》[^。！？；\n]{0,90}(?:提及|报道|報道|指出|显示|顯示|表明|发现|發現|验证|驗證|证实|證實|介绍|介紹))|(?:「[^」\n]{2,100}」[^。！？；\n]{0,90}(?:報告|示す|示した|指摘|発見|検証|確認|紹介))/iu
    );
    add(
      "named_external_resource",
      /\b(?:open[-\s]?source|publicly\s+available|released|available)\s+(?:["'“‘「『][^"'”’」』\n]{2,80}["'”’」』]|[A-Z][A-Za-z0-9._-]{2,})(?:\s+(?:Python|JavaScript|R))?\s+(?:toolkit|tool|library|package|repository|repo|dataset|platform|framework|model)\b|(?:开源|開源|公开可用|公開可用|已经发布|已經發布)[的\s]*(?:《[^》\n]{2,80}》|["'“‘「『][^"'”’」』\n]{2,80}["'”’」』]|[A-Z][A-Za-z0-9._-]{2,})(?:\s*(?:Python|JavaScript|R))?\s*(?:工具包|工具|库|庫|软件包|軟件包|项目|項目|仓库|倉庫|数据集|資料集|平台|框架|模型)|(?:オープンソース|公開済み|利用可能な)[の\s]*(?:「[^」\n]{2,80}」|[A-Z][A-Za-z0-9._-]{2,})(?:\s*(?:Python|JavaScript|R))?\s*(?:ツールキット|ツール|ライブラリ|パッケージ|リポジトリ|データセット|プラットフォーム|フレームワーク|モデル)/iu
    );
  }
  return unique(categories);
}

function sourceFreeExternalClaimAssessment(
  text = "",
  { allowExplicitSpeculation = false, requireNamedEvidenceGrounding = false } = {}
) {
  const segments = sourceFreeClaimSegments(text);
  const categories = [];
  const unsupported = [];
  for (const segment of segments) {
    const segmentCategories = sourceFreeExternalClaimCategoriesForSegment(segment, {
      requireNamedEvidenceGrounding,
    });
    if (!segmentCategories.length) continue;
    const forecastOnly =
      segmentCategories.length === 1 && segmentCategories[0] === "forecast";
    const inputInterpretationOnly =
      segmentCategories.every((category) => ["year", "forecast"].includes(category)) &&
      sourceFreeClaimSegmentOnlyClarifiesAmbiguousInput(segment);
    const proposedExperimentOnly =
      segmentCategories.every((category) =>
        ["benchmark_or_metric", "external_evidence", "validation"].includes(category)
      ) &&
      sourceFreeClaimSegmentOnlyProposesExperiment(segment);
    if (
      inputInterpretationOnly ||
      proposedExperimentOnly ||
      (forecastOnly &&
        (
          sourceFreeClaimSegmentOnlyMentionsCandidateForecast(segment) ||
          sourceFreeClaimSegmentOnlyDescribesTaskIntent(segment) ||
          sourceFreeClaimSegmentOnlyNegatesForecast(segment)
        ))
    ) {
      continue;
    }
    categories.push(...segmentCategories);
    const deniesVerification = sourceFreeClaimSegmentDeniesVerification(segment);
    const explicitlyUnverified = sourceFreeClaimSegmentHasExplicitUnverifiedFraming(segment);
    const explicitlySpeculative =
      allowExplicitSpeculation && sourceFreeClaimSegmentIsExplicitSpeculation(segment);
    const assertsEvidence = segmentCategories.some((category) =>
      [
        "validation",
        "external_evidence",
        "named_source_evidence",
        "named_external_resource",
      ].includes(category)
    );
    if (
      !deniesVerification &&
      (assertsEvidence || (!explicitlyUnverified && !explicitlySpeculative))
    ) {
      unsupported.push({
        categories: segmentCategories,
        preview: compact(segment, 240),
      });
    }
  }
  return {
    categories: unique(categories),
    unsupported,
    explicitlyUnverified:
      categories.length > 0 &&
      unsupported.length === 0 &&
      segments.some((segment) => sourceFreeClaimSegmentHasExplicitUnverifiedFraming(segment)),
    explicitlySpeculative:
      allowExplicitSpeculation &&
      categories.length > 0 &&
      unsupported.length === 0 &&
      segments.some((segment) => sourceFreeClaimSegmentIsExplicitSpeculation(segment)),
  };
}

function sourceFreeCompletionAuditClaimText(goal = "", candidateResult = "") {
  const contract = String(goal || "");
  const isCompletionAudit =
    /(?:^|\n)\s*Role\s*:\s*completion[_ -]?audit\s*(?:\n|$)/iu.test(contract) ||
    /\bcompletion[ -]+auditor\b/iu.test(contract);
  const hasAuditSchema =
    /\bcovered_item_ids\b/iu.test(contract) &&
    /\bmissing\b/iu.test(contract) &&
    /\blegitimate_blocker\b/iu.test(contract);
  if (!isCompletionAudit || !hasAuditSchema) return String(candidateResult || "");
  const raw = String(candidateResult || "").trim();
  const jsonText = raw.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/iu)?.[1] || raw;
  try {
    const value = JSON.parse(jsonText);
    if (!value || typeof value !== "object" || Array.isArray(value) || !Array.isArray(value.missing)) {
      return raw;
    }
    const missing = value.missing.map((item) => {
      if (!item || typeof item !== "object" || Array.isArray(item)) return item;
      const { requirement: _diagnosticRequirement, ...diagnosticMetadata } = item;
      return diagnosticMetadata;
    });
    return JSON.stringify({ ...value, missing });
  } catch {
    return raw;
  }
}

export function evaluateReaderFacingResearchEvidenceClaims({ candidateText = "" } = {}) {
  const assessment = sourceFreeExternalClaimAssessment(candidateText, {
    allowExplicitSpeculation: true,
    requireNamedEvidenceGrounding: true,
  });
  return {
    categories: assessment.categories,
    unsupportedClaims: assessment.unsupported,
    explicitlyUnverified: assessment.explicitlyUnverified,
    explicitlySpeculative: assessment.explicitlySpeculative,
  };
}

export function evaluateSourceFreeResponseClaims({
  goal = "",
  candidateResult = "",
  evidenceLedger = {},
} = {}) {
  if (!isResponseOnlyEvidenceScope(goal)) {
    return {
      checked: false,
      ok: true,
      reason: "Not a response-only evidence scope.",
      categories: [],
      hasEvidence: false,
      explicitlyUnverified: false,
      explicitlySpeculative: false,
    };
  }
  const hasEvidence =
    responseOnlyScopeHasFreshEvidenceManifest(goal) ||
    sourceFreeResponseHasEvidence(evidenceLedger);
  const allowExplicitSpeculation = sourceFreeRequestExplicitlyAsksForSpeculation(goal);
  const requireNamedEvidenceGrounding = sourceFreeRequestRequiresNamedEvidenceGrounding(goal);
  const claimAssessment = sourceFreeExternalClaimAssessment(
    sourceFreeCompletionAuditClaimText(goal, candidateResult),
    {
      allowExplicitSpeculation,
      requireNamedEvidenceGrounding,
    }
  );
  const categories = claimAssessment.categories;
  const unsupportedClaims = claimAssessment.unsupported;
  const explicitlyUnverified = claimAssessment.explicitlyUnverified;
  const explicitlySpeculative = claimAssessment.explicitlySpeculative;
  const ok = hasEvidence || categories.length === 0 || unsupportedClaims.length === 0;
  return {
    checked: true,
    ok,
    reason: ok
      ? hasEvidence
        ? "Current scoped evidence is available for response-only factual claims."
        : explicitlyUnverified
          ? "Every source-free external claim is locally framed as unverified hypothesis or unverifiable."
          : explicitlySpeculative
            ? "Source-free projections are locally framed as the assistant's own falsifiable speculation."
          : "No source-grounded external claim was detected."
      : `Source-free response-only output claimed external facts without current evidence: ${categories.join(", ")}.`,
    categories,
    unsupportedClaims,
    hasEvidence,
    explicitlyUnverified,
    explicitlySpeculative,
  };
}

export function scopedChatopsEvidenceGoal(goal = "", taskProfile = "") {
  const payload = parseAgintiEvidenceScope(goal);
  if (!payload) {
    const text = String(goal || "");
    const lines = text
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean);
    const finalInstruction = lines.slice(-3).join(" ");
    const hasQuotedChatContext =
      /^(?:context|conversation|messages?|recent\s+messages?|chat\s+context)\s*:/im.test(text) ||
      /^(?:message|msg|turn)\s*\d*\s*:/im.test(text);
    const requestsResponseOnly =
      /\b(?:return|reply|respond|answer|classify|route|output|emit)\b/i.test(finalInstruction) &&
      /\b(?:exactly|only|json|object|classification|answer|response|no\s+prose)\b/i.test(finalInstruction);
    if (hasQuotedChatContext && requestsResponseOnly) {
      return "Answer or classify the supplied chat context directly without external execution.";
    }
    return text;
  }
  const mode = String(payload.mode || "").trim().toLowerCase();
  if (isResponseOnlyEvidenceScope(goal)) {
    return "Answer the current chat turn directly without external execution.";
  }
  const request = String(payload.request || "").trim();
  const packetContract = scopedTaskPacketContract(goal);
  const repairOutputInstructions = packetContract.exactOutputPaths.map(
    (item) => `Rebuild and replace the exact output at \`${item}\`.`
  );
  return [request || String(goal || ""), ...repairOutputInstructions]
    .filter(Boolean)
    .join("\n");
}

export function scopedArtifactRoot(goal = "") {
  const payload = parseAgintiEvidenceScope(goal);
  if (!payload || String(payload.mode || "").trim().toLowerCase() !== "task") return "";
  return String(payload.artifact_root || "").trim();
}

function applyScopedArtifactRoot(items = [], artifactRoot = "") {
  if (!artifactRoot) return items;
  return items.map((item) => {
    const value = String(item || "").trim();
    if (!value || path.isAbsolute(value) || value.startsWith("~/") || /[\\/]/.test(value)) return value;
    return path.join(artifactRoot, value);
  });
}

function conditionalCommandPrefix(prefix = "") {
  let source = String(prefix || "");
  // Conditions inside quoted examples or earlier command arguments are data.
  // A semicolon starts an independent action; a comma alone does not end an
  // if/optional clause. Keep offsets stable while hiding quoted content.
  for (const quote of [...outputIntentSyntax(source).quotes].reverse()) {
    source = source.slice(0, quote.start) + " ".repeat(quote.end - quote.start) + source.slice(quote.end);
  }
  const block = source.split(/[;；]/u).at(-1) || "";
  return /(?:^|[,，]|\b(?:and|then)\b)\s*(?:(?:please|kindly|now)\s+|(?:can|could|would|will)\s+you\s+)*(?:(?:only\s+)?if\b|unless\b|only\s+when\b|when\s+(?:needed|necessary|available)\b|optionally\b|如果|若|如有需要|如有必要|必要时|必要時|可选|可選)/iu.test(block);
}

function prefixRequestsInlineCommandExecution(prefix = "") {
  if (conditionalCommandPrefix(prefix)) return false;
  const clauses = String(prefix || "")
    .split(
      /(?:[,;，；]+|\b(?:and\s+then|and|then|after\s+that|afterwards|finally|next)\b|(?:然后|然後|接着|接著|随后|隨後|最后|最後|并且|並且|以及|再))/i
    )
    .map((item) => item.trim())
    .filter(Boolean);
  let clause = clauses.at(-1) || String(prefix || "").trim();
  const preamble = /^(?:(?:please|kindly|now|also|separately|independently|additionally)\s+|(?:can|could|would|will)\s+you\s+|i\s+(?:want|need|would\s+like)\s+you\s+to\s+|you\s+(?:must|should|need\s+to|have\s+to)\s+|(?:help|assist)\s+me(?:\s+to)?\s+|(?:另外|此外|单独|單獨|另行|请你|請你|麻烦|麻煩|帮我|幫我|需要|必须|必須|请|請)\s*)/i;
  while (preamble.test(clause)) clause = clause.replace(preamble, "").trim();
  clause = clause.replace(/(?:[:：]|--?)\s*$/, "").trim();
  clause = clause
    .replace(
      /\b(commands?)\s+(?:without|while|before|after)\b[\s\S]*$/i,
      "$1"
    )
    .trim();
  return (
    /^(?:followed\s+by|run|rerun|re-run|execute|invoke|launch|verify|validate|check|confirm)(?:\s+(?:exactly|again|once))?(?:\s+(?:(?:the|this|that)\s+)?(?:(?:canonical|exact|required|following|declared|requested|specified|validator|validation|verification|acceptance|test|project)\s+)*(?:commands?|verifier|validator|verification|tests?|test\s+suite|suite)(?:\s+named)?)?\s*$/i.test(
      clause
    ) || /^(?:随后运行|隨後運行|接着运行|接著運行|运行|運行|执行|執行|调用|調用|验证|驗證|检查|檢查|确认|確認)\s*$/.test(clause)
  );
}

function sentenceContinuesRequestedCommandList(source = "", sentenceStart = -1, commandIndex = -1) {
  const prefix = String(source || "").slice(sentenceStart + 1, commandIndex).trim();
  if (!/^(?:these|those|the\s+following)\s+(?:commands?\s+)?(?:include|are)\b/i.test(prefix)) {
    return false;
  }

  const preceding = String(source || "").slice(0, Math.max(0, sentenceStart)).trimEnd();
  const previousStart = Math.max(
    preceding.lastIndexOf("\n"),
    preceding.lastIndexOf("."),
    preceding.lastIndexOf("!"),
    preceding.lastIndexOf("?"),
    preceding.lastIndexOf("。"),
    preceding.lastIndexOf("！"),
    preceding.lastIndexOf("？")
  );
  const previousSentence = preceding.slice(previousStart + 1).trim();
  return (
    /\b(?:run|rerun|re-run|execute|invoke|launch|verify|validate|check|confirm|follow)\b/i.test(previousSentence) &&
    /\b(?:exact|required|following|verification|validation|test|check)\b/i.test(previousSentence) &&
    /\bcommands?\b/i.test(previousSentence)
  );
}

function precedingLineRequestsInlineCommandExecution(source = "", commandIndex = -1) {
  const precedingSource = String(source || "").slice(
    0,
    Math.max(0, Number(commandIndex || 0))
  );
  const lastLineBreak = precedingSource.lastIndexOf("\n");
  const currentLinePrefix = precedingSource.slice(lastLineBreak + 1).trim();
  if (
    currentLinePrefix &&
    !/^(?:[-*+]|\d+[.)])$/u.test(currentLinePrefix)
  ) {
    return false;
  }
  const priorLinesSource =
    lastLineBreak >= 0 ? precedingSource.slice(0, lastLineBreak) : "";
  const lines = priorLinesSource.split(/\r?\n/);
  while (lines.length && !String(lines.at(-1) || "").trim()) lines.pop();
  const precedingLine = String(lines.at(-1) || "").trim();
  if (precedingLine && prefixRequestsInlineCommandExecution(precedingLine)) {
    return true;
  }

  const blockLines = [];
  while (lines.length && blockLines.length < 4) {
    const line = String(lines.pop() || "").trim();
    if (!line) break;
    blockLines.unshift(line);
  }
  const precedingBlock = blockLines.join(" ").trim();
  return Boolean(
    precedingBlock &&
      /(?:^|[.!?;:,。！？；：，])\s*(?:(?:then|next)\s+)?(?:please\s+|kindly\s+|now\s+)?(?:run|rerun|re-run|execute|invoke|launch|verify|validate|check|confirm)\b/i.test(
        precedingBlock
      ) &&
      /\b(?:exact|required|following|declared|requested|specified|validator|validation|verification|acceptance|test|project|command)\b/i.test(
        precedingBlock
      )
  );
}

function canonicalBareVerifierCommand(rawPath = "") {
  const candidate = String(rawPath || "").trim();
  if (
    !candidate ||
    candidate.length > 1000 ||
    /[\u0000-\u001f\u007f\s"'`$&|;<>()[\]{}*?!]/u.test(candidate) ||
    hasActiveShellExpansion(candidate)
  ) {
    return "";
  }
  const basename = path.basename(candidate).toLowerCase();
  if (!/(?:test|verify|check|contract|acceptance|audit|smoke|doctor|lint)/i.test(basename)) {
    return "";
  }
  if (/\.py$/i.test(candidate)) return `python3 ${candidate}`;
  if (/\.sh$/i.test(candidate)) return `bash ${candidate}`;
  if (/\.(?:cjs|mjs|js)$/i.test(candidate)) return `node ${candidate}`;
  return "";
}

function inferBareRequestedVerifierCommands(goal = "") {
  const commands = [];
  const source = stripForbiddenLanguage(goal);
  const sentencePattern = /(?:^|[!?。！？\n]|\.(?=\s))\s*(?:(?:please|kindly|now|also|separately|independently|additionally)\s+)*(?:run|execute|invoke|launch)\b([^!?。！？\n]{0,1200})/gi;
  const pathPattern = /(?:^|[\s,:，：])((?:(?:~|\.{1,2})?\/|[A-Za-z0-9_-]+\/)[A-Za-z0-9_./~-]*\.(?:py|sh|cjs|mjs|js))(?=$|[.\s,;，；])/gi;
  for (const sentence of source.matchAll(sentencePattern)) {
    const sentenceSource = String(sentence[0] || "");
    const sentenceBody = String(sentence[1] || "");
    const sentenceBodyOffset = Math.max(0, sentenceSource.indexOf(sentenceBody));
    const clause = String(sentence[1] || "").split(
      /[,;，；]\s*(?=(?:then\s+)?(?:commit|stage|push|publish|deploy|save|write|edit|patch|create|remove|delete|verify\s+(?:a|the)\s+(?:clean|final)|提交|暂存|推送|发布|保存|写入|编辑|修改|创建|删除|验证工作区)\b)/i,
      1
    )[0];
    for (const match of clause.matchAll(pathPattern)) {
      const pathOffset = String(match[0] || "").indexOf(String(match[1] || ""));
      const absolutePathIndex =
        Number(sentence.index || 0) +
        sentenceBodyOffset +
        Number(match.index || 0) +
        Math.max(0, pathOffset);
      if (indexFallsInsideInlineCommand(source, absolutePathIndex)) continue;
      const command = canonicalBareVerifierCommand(match[1]);
      if (command) commands.push(normalizeProjectCommand(command));
    }
  }
  return unique(commands).slice(0, 8);
}

function inferExplicitRequestedCommands(goal = "") {
  const source = stripForbiddenLanguage(goal);
  const inferredBareCommands = inferBareRequestedVerifierCommands(source);
  const explicitCommands = [];
  const inlineCode = /(?<!`)`([^`\r\n]+)`(?!`)/g;
  const boundaries = outputIntentSyntax(source).boundaries;
  let boundaryIndex = 0, sentenceStart = -1;
  for (const match of source.matchAll(inlineCode)) {
    const index = Number(match.index || 0);
    while (boundaryIndex < boundaries.length && boundaries[boundaryIndex] < index) sentenceStart = boundaries[boundaryIndex++];
    const prefix = source.slice(sentenceStart + 1, index).trimEnd();
    if (
      !prefixRequestsInlineCommandExecution(prefix) &&
      !sentenceContinuesRequestedCommandList(source, sentenceStart, index) &&
      !precedingLineRequestsInlineCommandExecution(source, index)
    ) {
      continue;
    }

    const command = normalizeProjectCommand(match[1]);
    if (
      !command ||
      command.length > 1000 ||
      /^\.[A-Za-z0-9_-]+$/u.test(command) ||
      /(?:^|\s)(?:\.{3}|…)(?:\s|$)/u.test(command) ||
      /[<>](?:PATH|FILE|COMMAND|VALUE)[<>]?/i.test(command) ||
      hasActiveShellExpansion(command)
    ) {
      continue;
    }
    const sequence = parseTopLevelShellSequence(command);
    if (
      !sequence.commands.length ||
      sequence.trailingSeparator ||
      sequence.openQuote ||
      sequence.trailingEscape ||
      sequence.separators.some((separator) => separator !== "&&")
    ) {
      continue;
    }
    const executableSegments = sequence.commands.every((segment) => {
      const tokens = tokenizeShellWords(segment);
      return Boolean(tokens.length && !String(tokens[0] || "").startsWith("-"));
    });
    if (executableSegments) explicitCommands.push(command);
  }
  const explicitTokenSets = explicitCommands.map((command) => tokenizeShellWords(command));
  const nonShadowedBareCommands = inferredBareCommands.filter((command) => {
    const bareTokens = tokenizeShellWords(command);
    return !explicitTokenSets.some(
      (tokens) =>
        tokens.length > bareTokens.length &&
        bareTokens.every((token, index) => tokens[index] === token)
    );
  });
  return unique([...nonShadowedBareCommands, ...explicitCommands]).slice(0, 8);
}

function routineCommandLooksReadOnly(command = "") {
  const normalized = normalizeProjectCommand(command);
  if (
    !normalized ||
    normalized.length > 1000 ||
    hasActiveShellExpansion(normalized)
  ) {
    return false;
  }
  const sequence = parseTopLevelShellSequence(normalized);
  if (
    !sequence.commands.length ||
    sequence.commands.length > 1 ||
    sequence.trailingSeparator ||
    sequence.openQuote ||
    sequence.trailingEscape ||
    sequence.separators.length
  ) {
    return false;
  }
  const unquoted = normalized.replace(/"[^"\n]*"|'[^'\n]*'/g, "");
  if (/[;&|<>`]/.test(unquoted)) return false;
  return /\b(?:status|health|doctor|inspect|check|show|list)\b|--json\b/i.test(
    normalized
  );
}

function parseRoutineCommandArray(line = "") {
  const start = String(line || "").indexOf("commands=");
  if (start < 0) return [];
  const source = String(line).slice(start + "commands=".length).trimStart();
  if (!source.startsWith("[")) return [];
  let inString = false;
  let escaped = false;
  for (let index = 0; index < source.length; index += 1) {
    const char = source[index];
    if (escaped) {
      escaped = false;
      continue;
    }
    if (char === "\\") {
      escaped = true;
      continue;
    }
    if (char === '"') {
      inString = !inString;
      continue;
    }
    if (char === "]" && !inString) {
      try {
        const parsed = JSON.parse(source.slice(0, index + 1));
        return Array.isArray(parsed) ? parsed.map(normalizeProjectCommand).filter(Boolean) : [];
      } catch {
        return [];
      }
    }
  }
  return [];
}

function matchedRoutineLines(goal = "") {
  const lines = String(goal || "").split(/\r?\n/);
  const selected = [];
  let active = false;
  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (/^Matched established routines\b/i.test(line)) {
      active = true;
      continue;
    }
    if (!active) continue;
    if (/^(?:Operating contract|Runtime|Repository evidence)\b/i.test(line)) break;
    if (!line) continue;
    if (/^-\s+/.test(line)) selected.push(line);
  }
  return selected;
}

export function inferAuthoritativeReadOnlyRoutine(goal = "") {
  const scope = parseAgintiEvidenceScope(goal);
  const request = String(scope?.request || scopedChatopsEvidenceGoal(goal) || "");
  const requestReadOnly = /\b(?:read[- ]only|inspect|checking|check|status|tell me|answer|report)\b/i.test(request) &&
    /\b(?:do not|don't|dont|never|without|no)\b[^.\n;]{0,180}\b(?:send|change|modify|edit|write|mutate|delete|publish|deploy)\b/i.test(request);
  for (const line of matchedRoutineLines(goal)) {
    if (!/\bready\s*=\s*true\b/i.test(line)) continue;
    const commands = parseRoutineCommandArray(line)
      .filter(routineCommandLooksReadOnly)
      .slice(0, 4);
    if (!commands.length) continue;
    const guidance = line.includes("guidance=")
      ? line.slice(line.indexOf("guidance=") + "guidance=".length)
      : line;
    const lowerGuidance = guidance.toLowerCase();
    const readOnlyRoutine =
      requestReadOnly ||
      /\bread[- ]only\b/.test(lowerGuidance) ||
      /\bdo not\b[^.\n;]{0,180}\b(?:send|change|modify|edit|write|mutate)\b/i.test(guidance);
    const authoritative =
      /\b(?:canonical|authoritative|run\b[^.\n;]{0,160}\bfirst|invoke\b[^.\n;]{0,160}\bfirst)\b/i.test(
        guidance
      );
    if (!readOnlyRoutine || !authoritative) continue;
    const forbiddenEvidenceScopes = [];
    if (/\bprivate\b/i.test(guidance)) forbiddenEvidenceScopes.push("private");
    if (/\braw\b/i.test(guidance)) forbiddenEvidenceScopes.push("raw");
    const routineId =
      line.match(/^-\s+`([^`]+)`/)?.[1] ||
      line.match(/^-\s+([A-Za-z0-9._:-]+)/)?.[1] ||
      "authoritative-routine";
    return {
      schemaVersion: 1,
      routineId: String(routineId).slice(0, 120),
      primaryCommand: commands[0],
      commands,
      readOnly: true,
      stopAfterPrimary: true,
      forbiddenEvidenceScopes: unique(forbiddenEvidenceScopes).slice(0, 4),
    };
  }
  return null;
}

function mandatoryInputReadPaths(goal, candidates) {
  const source = stripForbiddenLanguage(goal), syntax = outputIntentSyntax(source);
  let unquoted = source;
  for (const quote of [...syntax.quotes].reverse()) unquoted = unquoted.slice(0, quote.start) + " ".repeat(quote.end - quote.start) + unquoted.slice(quote.end);
  const japanese = new Set(japaneseFileIntentClauses(source).filter(clause => clause.kind === "read")
    .flatMap(clause => preservationFileReferences(clause.body).map(item => normalizedContractPath(item.path))));
  const actions = /\b(?:read|inspect|review|consult|examine|create|write|produce|generate|save|copy|fix|edit|update|repair|add|build|implement|delete|remove|rename|move|append|insert|replace)\b|读取|讀取|阅读|閱讀|查看|检查|檢查|创建|創建|写入|寫入|生成|保存|复制|複製|修改|更新|修复|修復|添加|新增|删除|刪除|移除|重命名|移动|移動|追加|插入|替换|替換/giu;
  const reader = /^(?:read|inspect|review|consult|examine|读取|讀取|阅读|閱讀|查看|检查|檢查)$/iu;
  return candidates.filter(value => {
    if (japanese.has(normalizedContractPath(value))) return true;
    for (let at = source.indexOf(value); at >= 0; at = source.indexOf(value, at + value.length)) {
      const quote = syntax.quotes.find(range => range.start < at && at < range.end);
      if (quote && source.slice(quote.start + 1, quote.end - 1).trim() !== value) continue;
      const start = (syntax.boundaries.findLast(index => index < at) ?? -1) + 1;
      const prefix = withoutFilePathMentions(unquoted.slice(start, at));
      if (prefix.length > 512) continue;
      const action = [...prefix.matchAll(actions)].at(-1);
      if (!action || !reader.test(action[0])) continue;
      const head = prefix.slice(0, action.index).split(/[,，]|\b(?:and|then|also)\b/iu).at(-1).trim();
      if (/^(?:(?:please|kindly|first|next|finally)\s+|(?:can|could|would|will)\s+you\s+|(?:请|請|先|再|然后|然後|帮我|幫我)\s*)*$/iu.test(head ? head + " " : "")) return true;
    }
    return false;
  });
}

const REPLY_FIELD = String.raw`(?:(?:the|its|their|these|original|observed|exact|source|catalog|publication|returned|reported)\s+){0,4}(?:urls?|links?|dates?|titles?|values?|numbers?|identifiers?|quotes?)\b`;
const COPY_REPLY_FIELDS = new RegExp(
  String.raw`\bcopy\s+${REPLY_FIELD}(?:(?:\s+and\s+|,\s*(?:and\s+)?)${REPLY_FIELD}){0,8}` +
  String.raw`(?:\s*\((?<note>[\w ,:-]{1,80})\))?(?<destination>\s+(?:in|into|to)\s+(?:your|the|this)\s+(?:reply|answer|response|chat))?(?=\s*(?:[.!?](?:\s|$)|;|$))`, "giu"
);

function inlineTextDeliveryEvidenceGoal(goal = "") {
  const source = String(goal || ""), syntax = outputIntentSyntax(source);
  let unquoted = source;
  for (const quote of [...syntax.quotes].reverse()) unquoted = unquoted.slice(0, quote.start) + " ".repeat(quote.end - quote.start) + unquoted.slice(quote.end);
  const destination = /\b(?:here|inline|in\s+(?:this|the)\s+chat)\b|(?:这里|這裡|聊天(?:里|裏|中)|このチャット|ここ[にで])/iu;
  const directive = /(?:^|[.!?。！？;；,，\n]|\b(?:and|then|also)\b)\s*(?:(?:please|kindly|just|only)\s+)*(?:(?:reply|answer|respond)\s+(?:(?:only|just)\s+)?(?:here|inline|in\s+(?:this|the)\s+chat)|(?:put|give|return|provide|show)\s+(?:(?:me|us)\s+)?(?:(?:the|a)\s+)?(?:reply|answer|response|text|draft)\s+(?:here|inline)|(?:请|請)?(?:直接|只)(?:在(?:这个|這個)?聊天(?:里|裏|中)|在这里|在這裡)?(?:回复|回覆|回答)|(?:このチャット|ここ)[にで])/iu;
  const globalInline = directive.test(unquoted);
  const preamble = /^(?:(?:please|kindly|now|just|only)\s+|(?:can|could|would|will)\s+you\s+|(?:i|we)\s+(?:want|need|would\s+like)\s+(?:you\s+)?to\s+|(?:请|請|帮我|幫我|麻烦|麻煩|直接)\s*|(?:在(?:这个|這個)?聊天(?:里|裏|中)|在这里|在這裡|このチャットに|このチャットで|ここに|ここで))/iu;
  const textCreation = /\b(?:draft|compose|generate|create|prepare|produce|write|rewrite|revise)\s+(?:(?:a|an|the|one|my|our|your|new|short|brief|quick|concise|friendly|polite|warm|rough|revised|final|simple|plain|text-only|thank-you|two-sentence|three-sentence)\s+){0,8}(?:reply|answer|response|message|letter|e-?mail|poem|paragraph|text|summary|outline|checklist|memo|note|plan|story|draft)\b(?!\.[a-z0-9]{1,8}\b|[/\\])|(?:起草|撰写|撰寫|生成|准备|準備)(?:(?:一段|一封|一份|一个|一個|简短|簡短|简洁|簡潔|友好|礼貌|禮貌)\s*){0,6}(?:回复|回覆|回答|消息|短文|摘要|清单|清單|信件)|(?:短い|簡潔な)?(?:返信|回答|文章|要約|箇条書き)を(?:生成|作成|書いて)/giu;
  const structuredReply = /\b(?:return|(?:reply|respond|answer)\s+with)\s+(?:(?:only|just|a|an|valid|single)\s+){0,3}json\b(?:\s+(?:object|array))?\s*(?=[{[.!?;]|$)/iu.test(unquoted);
  // Copying a field into an inline answer describes delivery of a value.
  // Preserve the positions used below and leave every separate file action intact.
  const delivery = source.replace(COPY_REPLY_FIELDS, (match, note, target, index) => {
    const start = (syntax.boundaries.findLast(boundary => boundary < index) ?? -1) + 1;
    const lead = source.slice(start, index).trim();
    if (!/^(?:(?:please|then|also)\s*)*$/iu.test(lead) ||
        (!structuredReply && !target) || syntax.quotes.some(q => q.start < index && index < q.end) ||
        (note && /\b(?:to|in|into|onto|under|file|clipboard|workspace|save|write)\b/iu.test(note))) return match;
    return "show" + match.slice(4);
  });
  return delivery.replace(textCreation, (match, index) => {
    if (syntax.quotes.some(quote => quote.start < index && index < quote.end)) return match;
    let start = 0, end = source.length;
    for (const boundary of syntax.boundaries) { if (boundary < index) start = boundary + 1; else { end = boundary; break; } }
    if (index - start > 512) return match;
    let lead = unquoted.slice(start, index).split(/[,，]|\b(?:and|then|also)\b/iu).at(-1).trimStart();
    while (preamble.test(lead)) lead = lead.replace(preamble, "").trimStart();
    if (lead.trim()) return match;
    const tail = source.slice(index + match.length, end).split(/[,，]|\b(?:and|then|also)\b/iu)[0];
    if (!globalInline && !destination.test(unquoted.slice(start, end))) return match;
    // Remove only the text-generation predicate, never its source, later
    // command, delivery action or declared file. A filename beside this
    // predicate is conservatively left to the normal artifact contract.
    if (/[\w.-]+\.[a-z0-9]{1,8}\b|[/\\]/iu.test(tail)) return match;
    return " ".repeat(match.length);
  });
}

export function deriveScsTaskContract({ goal = "", taskProfile = "", acceptanceCriteria = [] } = {}) {
  const originalEvidenceGoal = scopedChatopsEvidenceGoal(goal, taskProfile);
  // A bounded question about an already observed result is an answer request,
  // not permission to execute the old task again. Keep prohibitions/outcome,
  // but do not turn historical nouns into fresh file/command obligations.
  const instructionGoal = withoutExplanatoryLiteralData(inlineTextDeliveryEvidenceGoal(originalEvidenceGoal));
  const inlineArtifactMethod = /\b(?:explain|describe|outline|discuss)\s+how\s+to\s+(?:create|write|save|generate)\b/iu.test(instructionGoal) &&
    /\bhere\s+(?:in\s+)?chat\b|\bno\s+files?\s*(?:[.!?]|$)|\bno\s+(?:file|workspace)\s+(?:changes|writes)\b/iu.test(instructionGoal) &&
    !/[\/\\]|\b(?:read|inspect|search|research|browse|open|source|repository|workspace)\b/iu.test(instructionGoal) &&
    !hasPositiveExecutionRequest(instructionGoal) &&
    !/(?:^|[.!?;,\n]|\b(?:and|then|also)\b)\s*(?:(?:please|actually|now)\s+)*(?:create|write|save|generate|modify|edit|fix|repair|delete|remove|copy|move)\b/iu.test(instructionGoal);
  const evidenceGoal = inlineArtifactMethod || (isHistoricalDiagnosticQuestion(originalEvidenceGoal) && isReadOnlyDiagnosticGoal(originalEvidenceGoal, taskProfile))
    ? "" : instructionGoal;
  const executionGoal = textArtifactExecutionView(evidenceGoal);
  const copies = namedCopyIntent(evidenceGoal);
  const positiveEvidenceGoal = stripForbiddenLanguage(normalizeFileCreationIntent(evidenceGoal));
  const authoritativeRoutine = inferAuthoritativeReadOnlyRoutine(goal);
  const artifactRoot = scopedArtifactRoot(goal);
  const packetContract = scopedTaskPacketContract(goal);
  const requirementCategories = inferRequirementCategories(evidenceGoal, taskProfile, acceptanceCriteria);
  const requiredToolCalls = inferRequiredToolCalls(executionGoal);
  const advisoryInvocation = deriveAdvisoryInvocationContract(executionGoal);
  if (advisoryInvocation?.required && !requiredToolCalls.includes("delegate_agent")) requiredToolCalls.push("delegate_agent");
  const requiredGitActions = inferRequiredGitActions(executionGoal);
  if (requiredGitActions.length && !requirementCategories.includes("git")) {
    requirementCategories.push("git");
  }
  const requiresExternalEvidence =
    requirementCategories.length > 0 || requiredToolCalls.length > 0 || goalRequiresEvidence(positiveEvidenceGoal, taskProfile);
  const requiredEvidence = requirementCategories.map((category) => ({
    id: category,
    category,
    description: CATEGORY_LABELS[category] || category,
  }));
  const excludedOutputPaths = inferExplicitlyExcludedOutputPaths(evidenceGoal);
  const readOnlyCopySources = new Set(copies.pairs.filter(pair => !pair.sourceMayChange).map(pair => normalizedContractPath(pair.sourcePath)));
  const inferredOutputPaths = filterExplicitlyExcludedOutputPaths(
    uniquePathList([...inferExactOutputPaths(positiveEvidenceGoal), ...copies.pairs.map(pair => pair.destinationPath)], 24),
    excludedOutputPaths
  ).filter(item => !readOnlyCopySources.has(normalizedContractPath(item)));
  // Host compilation ownership is a runtime execution contract, not source
  // evidence. Keep it visible even when AGINTI_EVIDENCE_SCOPE_JSON narrows the
  // factual task text to an earlier user request.
  const hostManagedDocumentCompilation = hostManagedDocumentCompilationRequested(goal);
  const exactOutputPaths = filterExplicitlyExcludedOutputPaths(
    applyScopedArtifactRoot(inferredOutputPaths, artifactRoot),
    excludedOutputPaths
  ).filter(
    (item) =>
      !hostManagedDocumentCompilation ||
      path.extname(String(item || "")).toLocaleLowerCase("en-US") !== ".pdf"
  );
  // A prohibition on changing an input must not erase the obligation to read it.
  const preservedInputPaths = inferPreservedInputPaths(evidenceGoal);
  const exactInputPaths = inferExactInputPaths(positiveEvidenceGoal, preservedInputPaths, { preservationReads: copies.pairs.length === 0 })
    .filter((item) => !inferredOutputPaths.includes(item) && !exactOutputPaths.includes(item));
  const explicitInputReadPaths = inferExactInputPaths(positiveEvidenceGoal, preservedInputPaths, { preservationReads: false })
    .filter((item) => !inferredOutputPaths.includes(item) && !exactOutputPaths.includes(item));
  const requiredInputReadPaths = mandatoryInputReadPaths(evidenceGoal, explicitInputReadPaths);
  const declaredSourceRoots = inferDeclaredSourceRoots(evidenceGoal);
  let artifactGoal = executionGoal;
  for (const span of [...copies.spans].sort((a, b) => b.start - a.start)) artifactGoal = artifactGoal.slice(0, span.start) + " ".repeat(span.end - span.start) + artifactGoal.slice(span.end);
  const emptyOutputs = emptyOutputIntent(artifactGoal, exactOutputPaths);
  let requiredArtifactKinds = inferRequestedArtifactRequirements(
    emptyOutputs.artifactGoal,
    taskProfile
  );
  if (hostManagedDocumentCompilation) {
    requiredArtifactKinds = requiredArtifactKinds.filter(
      (item) =>
        String(item?.extension || "").toLocaleLowerCase("en-US") !== ".pdf" &&
        String(item?.kind || "") !== "printable-document"
    );
    const hasEditableDocumentSource = requiredArtifactKinds.some((item) => {
      const extension = String(item?.extension || "").toLocaleLowerCase("en-US");
      return extension === ".md" || extension === ".tex";
    });
    if (!hasEditableDocumentSource) {
      requiredArtifactKinds.push({
        id: "host-document-source",
        kind: "host-document-source",
        extensions: [".md", ".tex"],
        description: "editable Markdown or LaTeX source for host compilation",
      });
    }
  }
  const scopedArtifactDeliverable = Boolean(
    artifactRoot && goalRequestsScopedArtifactDeliverable(evidenceGoal)
  );
  const scopedArtifactOperation = Boolean(
    artifactRoot && goalRequestsScopedArtifactOperation(evidenceGoal)
  );
  return {
    version: 1,
    outputRoleInferenceVersion: 2,
    inputInstructionRoleVersion: 1,
    commandIntentInferenceVersion: 1,
    outcome: compact(originalEvidenceGoal || "Complete the requested task.", 500),
    taskProfile: String(taskProfile || "auto"),
    requiresExternalEvidence: requiresExternalEvidence || requiredInputReadPaths.length > 0,
    requiredEvidence,
    forbiddenActions: inferForbiddenActions(originalEvidenceGoal),
    exactOutputPaths,
    exactEmptyOutputPaths: emptyOutputs.paths,
    exactCopyRequirements: copies.pairs.map(pair => ({ ...pair, destinationPath: applyScopedArtifactRoot([pair.destinationPath], artifactRoot)[0] })),
    copyRequirementsOverflow: copies.overflow,
    requiredArtifactKinds,
    artifactRepairRequirements: packetContract.repairRequirements,
    artifactQualityIssues: packetContract.qualityIssues,
    hostManagedDocumentCompilation,
    scopedArtifactDeliverable,
    scopedArtifactOperation,
    excludedOutputPaths,
    artifactRoot,
    exactInputPaths,
    referenceOnlyInputPaths: uniquePathList([...exactInputPaths, ...exactOutputPaths, ...preservedInputPaths], 48)
      .filter(item => isReferenceOnlyDocumentRequest(evidenceGoal, item)),
    explicitInputReadPaths,
    requiredInputReadPaths,
    preservedInputPaths,
    advisoryInvocation,
    declaredSourceRoots,
    readOnlyReadiness: isReadOnlyReadinessTask(evidenceGoal),
    readOnlyDiagnostic: isReadOnlyDiagnosticGoal(originalEvidenceGoal, taskProfile),
    requiresPerSourceChecks: requiresPerSourceChecks(evidenceGoal),
    requiredToolCalls,
    requiredGitActions,
    requiredProjectCommands: unique([
      ...inferExplicitRequestedCommands(stripForbiddenLanguage(normalizeFileCreationIntent(executionGoal))),
      ...(authoritativeRoutine?.primaryCommand ? [authoritativeRoutine.primaryCommand] : []),
    ]).slice(0, 8),
    authoritativeRoutine,
    requiresWorkspaceMutation: goalRequestsWorkspaceMutation(evidenceGoal, taskProfile),
    requiresFileMutation: goalRequestsFileMutation(evidenceGoal, taskProfile),
    requiresSourceGrounding: requiresSourceGrounding(evidenceGoal),
    requiredTextTerms: inferRequiredTextTerms(positiveEvidenceGoal),
    requiredExecutableTerms: inferRequiredExecutableTerms(positiveEvidenceGoal),
    forbiddenTextTerms: inferForbiddenTextTerms(evidenceGoal),
    successCriteria: unique(acceptanceCriteria).slice(0, 10),
  };
}

function normalizeProjectCommand(value = "") {
  return canonicalizeShellCommand(value);
}

function pipelineStatusCommand(value = "", pipelineIndex = 0) {
  const sequence = parseTopLevelShellSequence(value);
  if (
    sequence.openQuote ||
    sequence.trailingEscape ||
    sequence.trailingSeparator ||
    sequence.commands.length < 2 ||
    sequence.separators.at(-1) !== "|"
  ) {
    return "";
  }

  let pipelineStart = sequence.commands.length - 1;
  while (pipelineStart > 0 && sequence.separators[pipelineStart - 1] === "|") {
    pipelineStart -= 1;
  }
  const commandIndex = pipelineStart + Number(pipelineIndex || 0);
  if (commandIndex < pipelineStart || commandIndex >= sequence.commands.length) return "";
  return normalizeProjectCommand(sequence.commands[commandIndex]);
}

export function parseNonMutatingExitStatusWrapper(value = "") {
  const normalized = normalizeProjectCommand(value);
  if (!normalized) return null;
  const label = "(?:EXIT|STATUS|RESULT)(?:_CODE)?";
  const pipelinePattern = new RegExp(
    `^(?<pipelineCommand>[\\s\\S]+);\\s*echo\\s+(?:"(?<doubleLabel>${label})\\s*[:=]\\s*\\$\\{PIPESTATUS\\[0\\]\\}"|(?<bareLabel>${label})\\s*[:=]\\s*\\$\\{PIPESTATUS\\[0\\]\\})$`,
    "i"
  );
  const pipelineMatch = normalized.match(pipelinePattern);
  if (pipelineMatch?.groups?.pipelineCommand) {
    const wrappedCommand = normalizeProjectCommand(pipelineMatch.groups.pipelineCommand);
    const command = pipelineStatusCommand(wrappedCommand, 0);
    if (command) {
      return {
        command,
        wrappedCommand,
        label: String(
          pipelineMatch.groups.doubleLabel || pipelineMatch.groups.bareLabel || ""
        ).toUpperCase(),
        statusSource: "pipeline",
        pipelineIndex: 0,
      };
    }
  }
  const patterns = [
    new RegExp(
      `^(?<command>[\\s\\S]+);\\s*echo\\s+(?:\"(?<doubleLabel>${label})\\s*[:=]\\s*\\$\\?\"|'(?<singleLabel>${label})\\s*[:=]\\s*\\$\\?'|(?<bareLabel>${label})\\s*[:=]\\s*\\$\\?)$`,
      "i"
    ),
    new RegExp(
      `^(?<command>[\\s\\S]+);\\s*printf\\s+(?:\"(?<doubleLabel>${label})\\s*[:=]\\s*%(?:s|d|i|u)\\\\n\"|'(?<singleLabel>${label})\\s*[:=]\\s*%(?:s|d|i|u)\\\\n')\\s+(?:\"\\$\\?\"|\\$\\?)$`,
      "i"
    ),
  ];
  for (const pattern of patterns) {
    const match = normalized.match(pattern);
    if (!match?.groups?.command) continue;
    return {
      command: normalizeProjectCommand(match.groups.command),
      label: String(
        match.groups.doubleLabel || match.groups.singleLabel || match.groups.bareLabel || ""
      ).toUpperCase(),
    };
  }
  return null;
}

export function parseExplicitExitStatus(value = "") {
  const match = String(value || "")
    .trimEnd()
    .match(/(?:^|\n)\s*(?:EXIT|STATUS|RESULT)(?:_CODE)?\s*[:=]\s*(-?\d+)\s*$/i);
  return match ? Number(match[1]) : null;
}

export function inferSuccessfulGitActionsFromCommandResult(payload = {}) {
  if (!payload || payload.blocked || payload.skipped) return [];
  const command = normalizeProjectCommand(payload.args?.command || payload.command || "");
  if (!command) return [];
  const exitWrapper = parseNonMutatingExitStatusWrapper(command);
  if (exitWrapper) {
    if (parseExplicitExitStatus(payload.stdout || payload.result || "") !== 0) return [];
    return inferGitActionsFromCommand(exitWrapper.command);
  }
  if (payload.ok === false || Number(payload.exitCode ?? 0) !== 0) return [];
  const inferred = inferGitActionsFromCommand(command);
  if (inferred.length) return inferred;

  // Shell expansion or a setup prefix can make the full command ambiguous to
  // the static parser. A canonical successful commit line plus an explicit
  // top-level `git commit` still provides concrete commit evidence.
  const output = String(payload.stdout || payload.result || "");
  if (
    /(?:^|[;&|]\s*)git\s+commit\b/i.test(command) &&
    /^\[[^\]\n]+\s+[0-9a-f]{7,}\]\s+\S+/mi.test(output)
  ) {
    return ["commit"];
  }
  return [];
}

export function buildTmuxGitIntent(command = "") {
  const text = String(command || "");
  // `$?` is expected in the explicit tmux exit marker. Remove only that
  // non-command expansion before parsing; all other shell expansion remains
  // subject to the normal ambiguity guard.
  const parseable = text.replace(/\$\?/g, "0");
  const actions = inferGitActionsFromCommand(parseable, {
    requireFailurePropagation: false,
  }).filter((action) => !isObservationalGitAction(action));
  const markers = [
    ...text.matchAll(/={3,}([A-Z0-9][A-Z0-9_-]{3,96}(?:START|BEGIN))={3,}/g),
  ].map((match) => String(match[0] || ""));
  if (!actions.length || !markers.length) return null;
  return {
    actions: unique(actions),
    markers: unique(markers).slice(0, 4),
  };
}

export function inferSuccessfulGitActionsFromTmuxCapture(intent = {}, payload = {}) {
  if (
    !intent ||
    !payload ||
    payload.ok === false ||
    payload.blocked ||
    String(payload.toolName || "") !== "tmux_capture_pane"
  ) {
    return [];
  }
  const content = [payload.content, payload.contentPreview, payload.contentTail]
    .map((item) => String(item || ""))
    .filter(Boolean)
    .join("\n");
  const markers = Array.isArray(intent.markers)
    ? intent.markers.map(String).filter(Boolean)
    : [];
  if (!content || !markers.length || !markers.some((marker) => content.includes(marker))) {
    return [];
  }
  const requested = Array.isArray(intent.actions)
    ? intent.actions.map((item) => String(item || "").toLowerCase()).filter(Boolean)
    : [];
  const verified = [];
  if (
    requested.includes("commit") &&
    /={3,}(?:GIT_)?COMMIT_EXIT\s*[:=]\s*0={3,}/i.test(content) &&
    /^\[[^\]\n]+\s+[0-9a-f]{7,}\]\s+\S+/mi.test(content)
  ) {
    verified.push("commit");
  }
  return verified;
}

export function reconcileTmuxGitEvidenceEvents(events = []) {
  const source = Array.isArray(events) ? events : [];
  const pendingStarts = new Map();
  const activeIntents = new Map();
  let goalRevision = 0;
  let mutationRevision = 0;

  return source.map((event) => {
    const type = String(event?.type || "");
    const data = event?.data && typeof event.data === "object" ? event.data : {};
    goalRevision = Math.max(
      goalRevision,
      Number(
        data.goalRevision ??
          (type === "goal.updated" ? data.revision : 0) ??
          0
      ) || 0
    );
    mutationRevision = Math.max(
      mutationRevision,
      Number(data.projectMutationRevision ?? data.mutationRevision ?? 0) || 0
    );

    const toolName = String(data.toolName || "");
    const target = String(data.target || data.args?.target || "");
    if (type === "tool.started" && toolName === "tmux_send_keys" && target) {
      const intent = buildTmuxGitIntent(data.args?.text || "");
      if (intent) {
        pendingStarts.set(target, {
          ...intent,
          target,
          goalRevision,
          mutationRevision,
        });
      } else {
        pendingStarts.delete(target);
        activeIntents.delete(target);
      }
      return event;
    }

    if (["tool.completed", "tool.failed"].includes(type) && toolName === "tmux_send_keys" && target) {
      const pending = pendingStarts.get(target);
      pendingStarts.delete(target);
      if (type === "tool.completed" && data.ok !== false && pending) {
        activeIntents.set(target, {
          ...pending,
          sentTextSha256: String(data.sentTextSha256 || ""),
        });
      } else {
        activeIntents.delete(target);
      }
      return event;
    }

    if (type === "tool.completed" && toolName === "tmux_capture_pane" && target) {
      const pending = activeIntents.get(target);
      const verifiedGitActions = inferSuccessfulGitActionsFromTmuxCapture(
        pending,
        data
      );
      if (verifiedGitActions.length) {
        activeIntents.delete(target);
        return {
          ...event,
          data: {
            ...data,
            verifiedGitActions,
            verifiedGitSource: "tmux_capture_pane",
            verifiedGitGoalRevision: Math.max(
              0,
              Number(pending.goalRevision || 0)
            ),
            verifiedGitMutationRevision: Math.max(
              0,
              Number(pending.mutationRevision || 0)
            ),
            verifiedGitCommandSha256: String(
              pending.sentTextSha256 || ""
            ),
          },
        };
      }
    }
    return event;
  });
}

export function successfulGitCommitProvesFileMutation(payload = {}) {
  if (!inferSuccessfulGitActionsFromCommandResult(payload).includes("commit")) return false;
  const output = String(payload.stdout || payload.result || "");
  return (
    /^\[[^\]\n]+\s+[0-9a-f]{7,}\]\s+\S+/mi.test(output) &&
    (/(?:^|\n)\s*\d+\s+files?\s+changed\b/mi.test(output) ||
      /(?:^|\n)\s*(?:create|delete|rename)\s+mode\s+\d+\s+/mi.test(output))
  );
}

function observedProjectCommandSatisfies(requiredCommand = "", item = {}) {
  const required = normalizeProjectCommand(requiredCommand);
  const observed = normalizeProjectCommand(item?.command || item?.target || "");
  const boundRequired = normalizeProjectCommand(item?.requiredProjectCommand || "");
  if (!required || !observed) return false;
  if (
    Object.prototype.hasOwnProperty.call(item, "explicitExitStatus") &&
    item.explicitExitStatus !== 0
  ) {
    return false;
  }
  if (boundRequired === required) return true;
  if (observed === required) return true;

  // Agents commonly preserve a command's exit code with
  // `command; echo "EXIT=$?"`. Accept only that narrow wrapper when the
  // captured evidence proves the wrapped command returned zero. Arbitrary
  // semicolon chains remain rejected because their final exit code can mask
  // an earlier failure.
  const exitProbe = parseNonMutatingExitStatusWrapper(observed);
  if (!exitProbe || exitProbe.command !== required) return false;
  return item?.explicitExitStatus === 0;
}

export function filterReferenceDocumentAcceptance(verification, { goal = "", commandCwd = "" } = {}) {
  if (!verification || typeof verification !== "object") return verification;
  const entries = Object.entries(verification.acceptanceBySource || {});
  if (!entries.length && verification.acceptanceSource) entries.push([verification.acceptanceSource, verification]);
  const normalize = name => {
    const raw = String(name || "").replace(/\\/gu, "/");
    return commandCwd && path.isAbsolute(raw) ? path.relative(commandCwd, raw).replace(/\\/gu, "/") : raw.replace(/^\.\//u, "");
  };
  const references = entries.filter(([name]) => isReferenceOnlyDocumentRequest(goal, normalize(name)));
  if (!references.length) return verification;
  const rest = entries.filter(entry => !references.includes(entry));
  const values = (rows, key) => new Set(rows.flatMap(([, value]) => Array.isArray(value?.[key]) ? value[key] : []));
  const filter = key => {
    const excluded = values(references, key), retained = values(rest, key);
    return (Array.isArray(verification[key]) ? verification[key] : []).filter(item => !excluded.has(item) || retained.has(item));
  };
  const excludedCommands = values(references, "requiredCommands"), retainedCommands = values(rest, "requiredCommands");
  return { ...verification, acceptanceBySource: Object.fromEntries(rest),
    requiredOutputs: filter("requiredOutputs"), requiredCommands: filter("requiredCommands"),
    contractRequiredCommands: (Array.isArray(verification.contractRequiredCommands) ? verification.contractRequiredCommands : []).filter(item => !excludedCommands.has(item) || retainedCommands.has(item)),
    acceptanceSource: rest.at(-1)?.[0] || "", acceptanceReadAt: rest.at(-1)?.[1]?.readAt || "" };
}

export function augmentScsTaskContractWithProjectVerification(contract = {}, state = {}, context = {}) {
  const verification = filterReferenceDocumentAcceptance(state?.meta?.projectVerification, {
    goal: context.goal || state.meta?.goalContract?.activeGoal || state.goal || "",
    commandCwd: context.commandCwd || state.commandCwd || "",
  });
  if (!verification || typeof verification !== "object") return contract;
  const profile = String(context.taskProfile || contract.taskProfile || verification.taskProfile || "auto").toLowerCase();
  const mutationRevision = Math.max(0, Number(verification.mutationRevision || 0));
  const discoveredTests = unique(
    (Array.isArray(verification.discoveredTests) ? verification.discoveredTests : [])
      .map((item) => String(item?.path || item || "").trim())
      .filter(Boolean)
  ).slice(0, 80);
  const excludedOutputPaths = unique(
    (Array.isArray(contract.excludedOutputPaths) ? contract.excludedOutputPaths : [])
      .map(normalizedContractPath)
      .filter(Boolean)
  ).slice(0, 24);
  const requiredOutputs = filterExplicitlyExcludedOutputPaths(
    applyScopedArtifactRoot(
      (Array.isArray(verification.requiredOutputs) ? verification.requiredOutputs : [])
        .map((item) => String(item || "").trim())
        .filter(Boolean),
      String(contract.artifactRoot || "")
    ),
    excludedOutputPaths
  ).slice(0, 64);
  const verificationRequiredProjectCommands = unique([
    ...(Array.isArray(verification.contractRequiredCommands)
      ? verification.contractRequiredCommands
      : []),
    ...(Array.isArray(verification.requiredCommands) ? verification.requiredCommands : []),
  ].map(normalizeProjectCommand).filter(Boolean)).slice(0, 24);
  const requiredProjectCommands = unique([
    ...(Array.isArray(contract.requiredProjectCommands) ? contract.requiredProjectCommands : []),
    ...verificationRequiredProjectCommands,
  ].map(normalizeProjectCommand).filter(Boolean)).slice(0, 24);
  const requiredCommandBatch = verification.requiredCommandBatch;
  const batchRequiredCommands = unique(
    (Array.isArray(requiredCommandBatch?.requiredCommands)
      ? requiredCommandBatch.requiredCommands
      : requiredCommandBatch?.key === JSON.stringify(requiredProjectCommands)
        ? requiredProjectCommands
        : [])
      .map(normalizeProjectCommand)
      .filter((command) => command && requiredProjectCommands.includes(command))
  );
  const requiredProjectCommandBatchId =
    requiredCommandBatch &&
    batchRequiredCommands.length > 0 &&
    requiredCommandBatch.key === JSON.stringify(batchRequiredCommands) &&
    requiredCommandBatch.id
      ? String(requiredCommandBatch.id)
      : "";
  const requiredProjectCommandRuns = requiredProjectCommandBatchId
    ? (Array.isArray(requiredCommandBatch.completedRuns) ? requiredCommandBatch.completedRuns : [])
        .map((run) => ({
          command: normalizeProjectCommand(run?.command || ""),
          mutationRevision: Math.max(0, Number(run?.mutationRevision || 0)),
        }))
        .filter((run) => run.command && requiredProjectCommands.includes(run.command))
    : [];
  const requiredEvidence = Array.isArray(contract.requiredEvidence)
    ? contract.requiredEvidence.map((item) => ({ ...item }))
    : [];
  const addEvidence = (category, description, details = {}) => {
    if (requiredEvidence.some((item) => item.category === category)) return;
    requiredEvidence.push({ id: category, category, description, ...details });
  };

  if (PROJECT_TEST_PROFILES.has(profile) && discoveredTests.length && mutationRevision > 0) {
    addEvidence("test", CATEGORY_LABELS.test, { minimumMutationRevision: mutationRevision });
  }
  if (requiredOutputs.some((item) => /\.(?:avif|bmp|gif|jpe?g|png|tiff?|webp)$/i.test(item))) {
    addEvidence("visual", CATEGORY_LABELS.visual);
  }

  const exactOutputPaths = filterExplicitlyExcludedOutputPaths([
    ...(Array.isArray(contract.exactOutputPaths) ? contract.exactOutputPaths : []),
    ...requiredOutputs,
  ], excludedOutputPaths).slice(0, 80);
  const requiresExternalEvidence = Boolean(
    contract.requiresExternalEvidence ||
    requiredEvidence.length ||
    exactOutputPaths.length ||
    requiredProjectCommands.length
  );
  return {
    ...contract,
    requiresExternalEvidence,
    requiredEvidence,
    exactOutputPaths,
    excludedOutputPaths,
    requiredProjectCommands,
    requiredProjectCommandBatchId,
    requiredProjectCommandBatchCommands: requiredProjectCommandBatchId
      ? batchRequiredCommands
      : [],
    requiredProjectCommandRuns,
    projectMutationRevision: mutationRevision,
    projectTestFiles: discoveredTests,
  };
}

function resolveContractPath(commandCwd = process.cwd(), rawPath = "") {
  const text = String(rawPath || "").trim();
  if (!text) return "";
  if (text.startsWith("~/")) return path.join(process.env.HOME || commandCwd, text.slice(2));
  if (text === "/workspace") return path.resolve(commandCwd || process.cwd());
  if (text.startsWith("/workspace/")) return path.resolve(commandCwd || process.cwd(), text.slice("/workspace/".length));
  if (path.isAbsolute(text)) return text;
  return path.resolve(commandCwd || process.cwd(), text);
}

function ownedEmptyOutputFile(commandCwd, absolutePath) {
  try {
    const stat = fs.lstatSync(absolutePath);
    if (!stat.isFile() || stat.nlink !== 1) return null;
    const relative = path.relative(fs.realpathSync(commandCwd), fs.realpathSync(absolutePath));
    if (relative === ".." || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) return null;
    return stat;
  } catch { return null; }
}

const ARTIFACT_SCAN_IGNORED_DIRECTORIES = new Set([
  ".aginti",
  ".aginti-sessions",
  ".git",
  ".hg",
  ".svn",
  "__pycache__",
  "node_modules",
  "vendor",
]);

function taskArtifactFreshnessBoundary(state = {}) {
  const lifecycle = Array.isArray(state.meta?.goalContract?.lifecycle)
    ? state.meta.goalContract.lifecycle
    : [];
  const lifecycleTimes = lifecycle
    .map((item) => Date.parse(String(item?.at || "")))
    .filter(Number.isFinite);
  if (lifecycleTimes.length) return Math.min(...lifecycleTimes) - 2000;
  const mutationTimes = (Array.isArray(state.meta?.projectVerification?.mutationHistory)
    ? state.meta.projectVerification.mutationHistory
    : [])
    .map((item) => Date.parse(String(item?.at || "")))
    .filter(Number.isFinite);
  return mutationTimes.length ? Math.min(...mutationTimes) - 2000 : 0;
}

function taskArtifactMutationPaths(state = {}) {
  const paths = new Set();
  for (const mutation of Array.isArray(state.meta?.projectVerification?.mutationHistory)
    ? state.meta.projectVerification.mutationHistory
    : []) {
    for (const candidate of Array.isArray(mutation?.paths) ? mutation.paths : []) {
      const normalized = normalizedContractPath(candidate);
      if (normalized) paths.add(normalized.toLocaleLowerCase("en-US"));
    }
  }
  return paths;
}

function collectRequestedArtifactCandidates(
  commandCwd = process.cwd(),
  state = {},
  artifactRoot = ""
) {
  const root = path.resolve(commandCwd || process.cwd());
  const freshnessBoundary = taskArtifactFreshnessBoundary(state);
  const mutationPaths = taskArtifactMutationPaths(state);
  const candidates = [];
  const seenFiles = new Set();
  const scanRoots = [];
  const appendScanRoot = (rawPath = "") => {
    const absolutePath = rawPath
      ? resolveContractPath(root, rawPath)
      : root;
    if (!absolutePath || scanRoots.includes(absolutePath)) return;
    try {
      if (!fs.statSync(absolutePath).isDirectory()) return;
    } catch {
      return;
    }
    scanRoots.push(absolutePath);
  };
  // A host-declared task artifact root is authoritative and usually sits deep
  // inside a large application workspace. Do not let an unrelated workspace
  // file satisfy a task-scoped deliverable when that boundary is present.
  if (artifactRoot) appendScanRoot(artifactRoot);
  else appendScanRoot();
  let visited = 0;
  for (const scanRoot of scanRoots) {
    const queue = [{ absolutePath: scanRoot, depth: 0 }];
    while (queue.length && candidates.length < 3000 && visited < 6000) {
      const current = queue.shift();
      visited += 1;
      let entries = [];
      try {
        entries = fs.readdirSync(current.absolutePath, { withFileTypes: true });
      } catch {
        continue;
      }
      for (const entry of entries) {
        if (entry.isSymbolicLink()) continue;
        const absolutePath = path.join(current.absolutePath, entry.name);
        if (entry.isDirectory()) {
          if (
            current.depth < 7 &&
            !ARTIFACT_SCAN_IGNORED_DIRECTORIES.has(entry.name) &&
            !entry.name.startsWith(".cache")
          ) {
            queue.push({ absolutePath, depth: current.depth + 1 });
          }
          continue;
        }
        if (!entry.isFile()) continue;
        if (seenFiles.has(absolutePath)) continue;
        seenFiles.add(absolutePath);
        let stat;
        try {
          stat = fs.statSync(absolutePath);
        } catch {
          continue;
        }
        if (!stat.size) continue;
        const relativePath = path.relative(root, absolutePath).replace(/\\/g, "/");
        const normalized = normalizedContractPath(relativePath).toLocaleLowerCase("en-US");
        const fresh = Boolean(
          mutationPaths.has(normalized) ||
            freshnessBoundary === 0 ||
            Number(stat.mtimeMs || 0) >= freshnessBoundary
        );
        candidates.push({
          path: relativePath,
          extension: path.extname(entry.name).toLocaleLowerCase("en-US"),
          basename: entry.name.toLocaleLowerCase("en-US"),
          bytes: stat.size,
          mtimeMs: Number(stat.mtimeMs || 0),
          fresh,
        });
      }
    }
  }
  return candidates;
}

function requestedArtifactRequirementMatches(requirement = {}, candidate = {}) {
  const extension = String(candidate.extension || "").toLocaleLowerCase("en-US");
  const basename = String(candidate.basename || "").toLocaleLowerCase("en-US");
  if (requirement.kind === "format") {
    return extension === String(requirement.extension || "").toLocaleLowerCase("en-US");
  }
  if (["editable-presentation", "printable-document", "visual-preview", "host-document-source"].includes(requirement.kind)) {
    const extensions = new Set(
      (Array.isArray(requirement.extensions) ? requirement.extensions : [])
        .map((item) => String(item || "").toLocaleLowerCase("en-US"))
    );
    if (!extensions.has(extension)) return false;
    if (
      requirement.kind === "host-document-source" &&
      (
        /^(?:agent[-_]?routine[-_]?cheat[-_]?sheet|routine[-_]?contract)\.(?:md|tex)$/i.test(
          basename
        ) ||
        /(?:^|\/)delivery(?:\/|$)/i.test(String(candidate.path || ""))
      )
    ) {
      return false;
    }
    if (requirement.kind === "visual-preview") {
      return /(?:preview|contact[-_ ]?sheet|overview|thumbnail|render)/i.test(basename);
    }
    return true;
  }
  if (requirement.kind === "practice-material") {
    return /(?:practice|worksheet|exercise|handout|activity)/i.test(basename) &&
      /\.(?:docx|html?|md|odt|pdf|tex|txt)$/i.test(extension);
  }
  if (requirement.kind === "answer-material") {
    return /(?:answer|solution|worked[-_ ]?answers?)/i.test(basename) &&
      /\.(?:docx|html?|md|odt|pdf|tex|txt)$/i.test(extension);
  }
  if (requirement.kind === "reproducible-build-entrypoint") {
    return (
      /^(?:makefile|justfile)$/i.test(basename) ||
      /(?:^|[-_])(?:build|compile|export|generate|render)(?:[-_.]|$)/i.test(basename)
    ) && /(?:^makefile$|^justfile$|\.(?:cjs|js|mjs|py|sh|ts)$)/i.test(basename);
  }
  return false;
}

export function evaluateRequestedArtifactRequirements(
  contract = {},
  { commandCwd = process.cwd(), state = {} } = {}
) {
  const requirements = Array.isArray(contract.requiredArtifactKinds)
    ? contract.requiredArtifactKinds
    : [];
  if (!requirements.length) {
    return {
      ok: true,
      checked: false,
      requirements: [],
      satisfied: [],
      missing: [],
      candidates: [],
      reason: "No semantic artifact-set contract was inferred.",
    };
  }
  const candidates = collectRequestedArtifactCandidates(
    commandCwd,
    state,
    String(contract.artifactRoot || "")
  );
  const requireFresh = contract.requiresFileMutation === true;
  const usableCandidates = requireFresh
    ? candidates.filter((candidate) => candidate.fresh)
    : candidates;
  const satisfied = [];
  const missing = [];
  for (const requirement of requirements) {
    const matches = usableCandidates.filter((candidate) =>
      requestedArtifactRequirementMatches(requirement, candidate)
    );
    if (matches.length) {
      satisfied.push({
        ...requirement,
        paths: matches.map((candidate) => candidate.path).slice(0, 12),
      });
    } else {
      missing.push(requirement);
    }
  }
  return {
    ok: missing.length === 0,
    checked: true,
    requirements,
    satisfied,
    missing,
    candidates: usableCandidates.slice(0, 120),
    reason: missing.length
      ? `Missing requested artifact deliverables: ${missing
          .map((item) => item.description || item.id)
          .join(", ")}.`
      : "Every requested artifact format and role has a fresh workspace deliverable.",
  };
}

const PROJECT_SOURCE_PATH_PATTERN =
  /\.(?:c|cc|cpp|cxx|h|hh|hpp|cs|go|java|js|jsx|ts|tsx|mjs|cjs|kt|kts|php|py|r|rb|rs|scala|sh|sql|swift|vue|svelte|jl)$/i;
const PROJECT_SOURCE_MANIFEST_PATTERN =
  /(?:^|\/)(?:CMakeLists\.txt|Cargo\.toml|Gemfile|Makefile|Package\.swift|build\.gradle(?:\.kts)?|go\.mod|package\.json|pom\.xml|pyproject\.toml|requirements[^/]*\.txt)$/i;
const GENERATED_SOURCE_PATH_PATTERN =
  /(?:^|\/)(?:\.aginti|\.aginti-sessions|artifacts?|build|coverage|dist|node_modules|outputs?|target|vendor)(?:\/|$)/i;
const TEST_COMMAND_PATTERNS = Object.freeze([
  /(?:^|[;&|]\s*|\s)python\d*(?:\.\d+)?\s+-m\s+(?:pytest|unittest)\b/i,
  /(?:^|[;&|]\s*|\s)(?:pytest|jest|vitest|phpunit|rspec)\b/i,
  /(?:^|[;&|]\s*|\s)npx\s+(?:jest|mocha|pytest|vitest)\b/i,
  /(?:^|[;&|]\s*|\s)(?:npm|pnpm|yarn|bun)\s+(?:test|run\s+(?:test|check)(?::[^\s;&|]+)?)(?:\s|$)/i,
  /(?:^|[;&|]\s*|\s)(?:cargo|deno|dotnet|go|swift)\s+test\b/i,
  /(?:^|[;&|]\s*|\s)node\s+--test\b/i,
  /(?:^|[;&|]\s*|\s)(?:ctest|make\s+(?:check|test)|mvn\w*\s+(?:test|verify))\b/i,
  /(?:^|[;&|]\s*|\s)(?:gradle\w*|\.\/gradlew)\s+[^;&|\n]*\btest\b/i,
]);

function projectSourceMutationPath(value = "") {
  const cleaned = String(value || "").trim().replace(/\\/g, "/");
  if (!cleaned || GENERATED_SOURCE_PATH_PATTERN.test(cleaned)) return false;
  return PROJECT_SOURCE_PATH_PATTERN.test(cleaned) || PROJECT_SOURCE_MANIFEST_PATTERN.test(cleaned);
}

function projectTestCommand(value = "") {
  const command = String(value || "").trim();
  return Boolean(command && TEST_COMMAND_PATTERNS.some((pattern) => pattern.test(command)));
}

function evaluateProjectTestVerification(events = []) {
  const eventList = Array.isArray(events) ? events : [];
  let testFiles = [];
  for (const event of eventList) {
    const data = event?.data && typeof event.data === "object" ? event.data : {};
    if (event?.type !== "tool.completed" || data.toolName !== "inspect_project" || data.ok === false) continue;
    testFiles = unique([
      ...testFiles,
      ...(Array.isArray(data.testFiles) ? data.testFiles : [])
        .map((item) => String(item?.path || item || "").trim())
        .filter(Boolean),
    ]);
  }
  if (testFiles.length === 0) {
    return { ok: true, checked: false, reason: "No project tests were discovered." };
  }

  const mutations = [];
  for (let index = 0; index < eventList.length; index += 1) {
    const event = eventList[index];
    const data = event?.data && typeof event.data === "object" ? event.data : {};
    if (event?.type !== "file.changed") continue;
    const changedPath = String(data.path || data.file || data.change?.path || "").trim();
    if (projectSourceMutationPath(changedPath)) mutations.push({ index, path: changedPath });
  }
  if (mutations.length === 0) {
    return { ok: true, checked: false, reason: "No source or build manifest changed after test discovery." };
  }

  const lastMutation = mutations.at(-1);
  const testRuns = [];
  for (let index = lastMutation.index + 1; index < eventList.length; index += 1) {
    const event = eventList[index];
    const data = event?.data && typeof event.data === "object" ? event.data : {};
    const command = String(data.args?.command || "").trim();
    const recordedProjectTest =
      data.projectTest && typeof data.projectTest === "object"
        ? data.projectTest
        : null;
    if (
      event?.type !== "tool.completed" ||
      data.toolName !== "run_command" ||
      (!projectTestCommand(command) && !recordedProjectTest)
    ) {
      continue;
    }
    const exitCode = Number.isInteger(data.exitCode) ? data.exitCode : null;
    testRuns.push({
      command,
      exitCode,
      passed: recordedProjectTest
        ? recordedProjectTest.passed === true
        : exitCode === 0,
      source: recordedProjectTest ? "project-verification-ledger" : "command-pattern",
    });
  }

  if (testRuns.length === 0) {
    return {
      ok: false,
      checked: true,
      testFiles: testFiles.slice(0, 12),
      changedPaths: mutations.map((item) => item.path).slice(-12),
      testRuns: [],
      reason: `Source changed after inspect_project discovered tests, but no relevant test command succeeded after the latest source change (${lastMutation.path}). Run the focused project tests and finish only after exit 0.`,
    };
  }

  const lastRun = testRuns.at(-1);
  const ok = lastRun.passed === true;
  return {
    ok,
    checked: true,
    testFiles: testFiles.slice(0, 12),
    changedPaths: mutations.map((item) => item.path).slice(-12),
    testRuns: testRuns.slice(-8),
    reason: ok
      ? `A relevant test command passed after the latest source change: ${lastRun.command}.`
      : `The latest relevant test command did not pass after the latest source change (exit ${lastRun.exitCode ?? "unknown"}): ${lastRun.command}.`,
  };
}

const STANDARD_SHELL_COMMANDS = new Set([
  ".",
  "alias",
  "cat",
  "cd",
  "chmod",
  "cp",
  "echo",
  "eval",
  "exec",
  "export",
  "find",
  "head",
  "ls",
  "mkdir",
  "printf",
  "pwd",
  "return",
  "rg",
  "sed",
  "set",
  "shift",
  "source",
  "stat",
  "tail",
  "test",
  "trap",
  "umask",
  "unalias",
  "unset",
  "wc",
]);

const NON_COMMAND_FIRST_TOKENS = new Set([
  "complete",
  "completed",
  "done",
  "error",
  "failed",
  "failure",
  "info",
  "output",
  "processing",
  "ready",
  "result",
  "status",
  "success",
  "total",
  "warning",
]);

const SCRIPT_INTERPRETERS = new Set(["bash", "bun", "node", "python", "python3", "sh", "zsh"]);
const INLINE_COMMAND_EXECUTABLES = new Set([
  ...SCRIPT_INTERPRETERS,
  "conda",
  "curl",
  "deno",
  "ffmpeg",
  "git",
  "npm",
  "npx",
  "pdflatex",
  "pip",
  "pip3",
  "pnpm",
  "tmux",
  "wget",
  "yarn",
]);

function unquoteShellToken(value = "") {
  return String(value || "").replace(/^['"]|['"]$/g, "");
}

function shellCommandSegments(value = "") {
  const segments = [];
  let current = "";
  let quote = "";
  let escaped = false;
  const source = String(value || "");
  const flush = () => {
    const segment = current.trim();
    if (segment) segments.push(segment);
    current = "";
  };
  for (let index = 0; index < source.length; index += 1) {
    const character = source[index];
    if (escaped) {
      current += character;
      escaped = false;
      continue;
    }
    if (character === "\\") {
      current += character;
      escaped = true;
      continue;
    }
    if (quote) {
      current += character;
      if (character === quote) quote = "";
      continue;
    }
    if (character === "'" || character === '"') {
      quote = character;
      current += character;
      continue;
    }
    const pair = source.slice(index, index + 2);
    if (pair === "&&" || pair === "||") {
      flush();
      index += 1;
      continue;
    }
    if (character === ";" || character === "|") {
      flush();
      continue;
    }
    current += character;
  }
  flush();
  return segments;
}

function commandSubcommands(tokens = [], startIndex = 0, limit = 2) {
  const subcommands = [];
  for (let index = startIndex; index < tokens.length && subcommands.length < limit; index += 1) {
    const token = unquoteShellToken(tokens[index]);
    if (!token || token.startsWith("-")) break;
    if (
      /^[A-Z][A-Z0-9_-]*$/.test(token) ||
      token.startsWith("$") ||
      token.startsWith("<") ||
      token.includes("/") ||
      /\.[a-z0-9]{1,8}$/i.test(token) ||
      !/^[a-z0-9_-]+$/i.test(token)
    ) {
      break;
    }
    subcommands.push(token.toLowerCase());
  }
  return subcommands;
}

function shellLogicalLines(value = "") {
  const logical = [];
  let pending = "";
  for (const rawLine of String(value || "").split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    pending = `${pending}${pending ? " " : ""}${line.replace(/\\\s*$/, "")}`.trim();
    if (/\\\s*$/.test(line)) continue;
    logical.push(pending);
    pending = "";
  }
  if (pending) logical.push(pending);
  return logical;
}

const SUBSTANTIVE_RUNTIME_READ_COMMANDS = new Set([
  "cat",
  "find",
  "grep",
  "head",
  "ls",
  "rg",
  "sed",
  "stat",
  "tail",
  "test",
  "wc",
]);

function isSubstantiveRuntimeCheck(segment = "") {
  if (commandSignature(segment)) return true;
  const tokens = String(segment || "").trim().match(/(?:[^\s"']+|"[^"]*"|'[^']*')+/g) || [];
  while (tokens.length && /^(?:sudo|env)$/i.test(tokens[0])) tokens.shift();
  while (tokens.length && /^[A-Za-z_][A-Za-z0-9_]*=/.test(tokens[0])) tokens.shift();
  if (tokens.length < 2) return false;
  return SUBSTANTIVE_RUNTIME_READ_COMMANDS.has(unquoteShellToken(tokens[0]).toLowerCase());
}

function commandSignature(value = "") {
  let text = String(value || "")
    .trim()
    .replace(/^\s*(?:[-*]\s+|\$\s+|>\s+)/, "")
    .replace(/\s+/g, " ");
  if (!text || /^https?:\/\//i.test(text) || /^(?:output|result|status|path|file)\s*:/i.test(text)) return "";
  if (/(?:^|\s)(?:\.\.\.|…)(?:\s|$)/.test(text)) return "";
  const tokens = text.match(/(?:[^\s"']+|"[^"]*"|'[^']*')+/g) || [];
  while (tokens.length && /^(?:sudo|env)$/i.test(tokens[0])) tokens.shift();
  while (tokens.length && /^[A-Za-z_][A-Za-z0-9_]*=/.test(tokens[0])) tokens.shift();
  if (!tokens.length) return "";
  const firstRaw = unquoteShellToken(tokens[0]);
  const first = firstRaw.toLowerCase();
  if (
    firstRaw.startsWith("-") ||
    /^\d/.test(firstRaw) ||
    (!firstRaw.includes("/") && /\.[a-z0-9]{1,8}$/i.test(firstRaw)) ||
    !/^[./~a-z0-9_-]+$/i.test(first) ||
    STANDARD_SHELL_COMMANDS.has(first) ||
    NON_COMMAND_FIRST_TOKENS.has(first) ||
    (!firstRaw.includes("/") && /^[A-Z]/.test(firstRaw))
  ) {
    return "";
  }
  const second = unquoteShellToken(tokens[1]);
  if (!second) return "";
  if (second === "--help" || second === "-h") return `${first} ${second}`;
  if (SCRIPT_INTERPRETERS.has(first)) {
    if (["-c", "-e", "--eval"].includes(second)) return `${first} ${second}`;
    if (second === "-m") {
      const moduleName = unquoteShellToken(tokens[2]);
      return moduleName ? `${first} -m ${moduleName}`.toLowerCase() : "";
    }
    const scriptIndex = tokens.findIndex((token, index) => index > 0 && !String(token).startsWith("-"));
    if (scriptIndex < 1) return "";
    const script = unquoteShellToken(tokens[scriptIndex]);
    if (!script || script === "..." || !/^[./~a-z0-9_-]+$/i.test(script)) return "";
    const subcommands = commandSubcommands(tokens, scriptIndex + 1);
    return [first, script, ...subcommands].join(" ").toLowerCase();
  }
  if (first === "conda" && second === "run") {
    let innerIndex = 2;
    while (innerIndex < tokens.length) {
      const token = unquoteShellToken(tokens[innerIndex]);
      if (["-n", "--name", "-p", "--prefix"].includes(token)) {
        innerIndex += 2;
        continue;
      }
      if (token.startsWith("-")) {
        innerIndex += 1;
        continue;
      }
      break;
    }
    const inner = commandSignature(tokens.slice(innerIndex).join(" "));
    return inner ? `conda run ${inner}` : "conda run";
  }
  if (first === "deno" && second === "run") {
    const scriptIndex = tokens.findIndex((token, index) => index > 1 && !String(token).startsWith("-"));
    const script = scriptIndex > 1 ? unquoteShellToken(tokens[scriptIndex]) : "";
    const subcommands = script ? commandSubcommands(tokens, scriptIndex + 1) : [];
    return script ? [first, "run", script, ...subcommands].join(" ").toLowerCase() : `${first} run`;
  }
  if (["npm", "pnpm", "yarn"].includes(first) && ["run", "run-script"].includes(second)) {
    const script = unquoteShellToken(tokens[2]);
    return script && !script.startsWith("-") ? `${first} ${second} ${script}`.toLowerCase() : `${first} ${second}`;
  }
  if (second.startsWith("-")) return first;
  const subcommands = commandSubcommands(tokens, 1);
  return subcommands.length ? [first, ...subcommands].join(" ") : "";
}

function looksLikeInlineCommandSnippet(value = "") {
  const tokens = String(value || "").match(/(?:[^\s"']+|"[^"]*"|'[^']*')+/g) || [];
  if (tokens.length < 2) return false;
  const first = unquoteShellToken(tokens[0]).toLowerCase();
  if (INLINE_COMMAND_EXECUTABLES.has(first) || first.includes("/") || /\.(?:bash|c?js|mjs|py|sh)$/.test(first)) {
    return true;
  }
  return !unquoteShellToken(tokens[1]).startsWith("-") && Boolean(commandSignature(value));
}

function markdownCommandClaims(content = "") {
  const claims = [];
  const fencedRanges = [];
  const source = String(content || "");
  const fencePattern = /```([^\n`]*)\n([\s\S]*?)```/g;
  for (const match of source.matchAll(fencePattern)) {
    const language = String(match[1] || "").trim().toLowerCase();
    if (/^(?:bash|sh|shell|zsh)$/.test(language)) {
      claims.push(...shellLogicalLines(match[2]));
    } else if (/^(?:console|terminal)$/.test(language)) {
      claims.push(
        ...String(match[2] || "")
          .split(/\r?\n/)
          .filter((line) => /^\s*[$>]\s+/.test(line))
          .map((line) => line.replace(/^\s*[$>]\s+/, ""))
      );
    }
    fencedRanges.push([match.index, match.index + match[0].length]);
  }
  const outsideFences = [...source];
  for (const [start, end] of fencedRanges) outsideFences.fill(" ", start, end);
  for (const match of outsideFences.join("").matchAll(/`([^`\n]{2,300})`/g)) {
    const snippet = String(match[1] || "").trim();
    if (looksLikeInlineCommandSnippet(snippet)) claims.push(snippet);
  }
  const bySignature = new Map();
  for (const claim of claims) {
    for (const segment of shellCommandSegments(claim)) {
      const signature = commandSignature(segment);
      if (signature && !bySignature.has(signature)) bySignature.set(signature, { claim: segment, signature });
    }
  }
  return [...bySignature.values()];
}

export function extractMarkdownCommandEvidence(content = "", source = "", limit = 40) {
  return markdownCommandClaims(content)
    .slice(0, Math.max(1, Number(limit) || 40))
    .map((item) => ({
      signature: item.signature,
      command: String(item.claim || "").trim(),
      source: String(source || ""),
    }));
}

const PATH_CLAIM_EXTENSIONS = new Set([
  "3mf",
  "c",
  "cpp",
  "csv",
  "docx",
  "env",
  "h",
  "html",
  "ini",
  "jpeg",
  "jpg",
  "js",
  "json",
  "jsonl",
  "md",
  "mov",
  "ndjson",
  "mp3",
  "mp4",
  "pdf",
  "png",
  "py",
  "sh",
  "step",
  "stl",
  "svg",
  "tex",
  "toml",
  "ts",
  "tsx",
  "txt",
  "wav",
  "webp",
  "xml",
  "yaml",
  "yml",
  "zip",
]);

function cleanPathToken(value = "") {
  let token = unquoteShellToken(String(value || "").trim())
    .replace(/^[`([{]+/, "")
    .replace(/`+[.,;:]?$/, "")
    .replace(/[\])},:;]+$/, "")
    .trim();
  if (/^[A-Za-z_][A-Za-z0-9_]*=/.test(token)) token = token.slice(token.indexOf("=") + 1);
  return unquoteShellToken(token).trim();
}

function looksLikePathClaim(value = "") {
  const token = cleanPathToken(value);
  if (
    !token ||
    token === "/" ||
    /^(?:\.{3}|…)(?:\/|$)/.test(token) ||
    /^(?:Africa|America|Antarctica|Arctic|Asia|Atlantic|Australia|Europe|Indian|Pacific)\/[A-Za-z0-9_+.-]+$/.test(token) ||
    /(?:^|\/)\.{3}(?:\/|$)/.test(token) ||
    /[{}]/.test(token) ||
    /[*?]/.test(token) ||
    token.startsWith("-") ||
    /^https?:\/\//i.test(token) ||
    /^(?:[<>|&]|\$)$/.test(token)
  ) return false;
  if (/^(?:~\/|\.{1,2}\/|\/|\$\{?[A-Za-z_][A-Za-z0-9_]*\}?\/)/.test(token)) return true;
  if (token.endsWith("/") && token.includes("/")) return true;
  const extension = token.match(/\.([A-Za-z0-9]{1,8})$/)?.[1]?.toLowerCase() || "";
  if (extension && PATH_CLAIM_EXTENSIONS.has(extension)) return true;
  if (/^[A-Za-z][A-Za-z0-9_-]*(?:\/[A-Za-z][A-Za-z0-9_-]*)+$/.test(token)) return false;
  return token.includes("/");
}

function pathClaimsFromSnippet(value = "") {
  const claims = [];
  const source = String(value || "").trim();
  if (!source) return claims;
  if (looksLikePathClaim(source) && !/\s/.test(source)) claims.push(cleanPathToken(source));
  const tokens = source.match(/(?:[^\s"']+|"[^"]*"|'[^']*')+/g) || [];
  for (const token of tokens) {
    const cleaned = cleanPathToken(token);
    if (looksLikePathClaim(cleaned)) claims.push(cleaned);
  }
  return claims;
}

function markdownPathClaims(content = "") {
  const source = String(content || "");
  const claims = [];
  for (const match of source.matchAll(/```[^\n`]*\n([\s\S]*?)```/g)) {
    claims.push(...pathClaimsFromSnippet(match[1]));
  }
  for (const match of source.matchAll(/`([^`\n]{1,500})`/g)) {
    claims.push(...pathClaimsFromSnippet(match[1]));
  }
  for (const match of source.matchAll(/(?:^|[\s("'])((?:~\/|\.{1,2}\/|\/)[^\s"'`),;]{1,300})/gm)) {
    const cleaned = cleanPathToken(match[1]);
    if (looksLikePathClaim(cleaned)) claims.push(cleaned);
  }
  const uniqueClaims = new Map();
  for (const claim of claims) {
    const cleaned = cleanPathToken(claim);
    if (cleaned && !uniqueClaims.has(cleaned)) uniqueClaims.set(cleaned, { path: cleaned });
  }
  return [...uniqueClaims.values()];
}

export function extractMarkdownPathEvidence(content = "", source = "", limit = 80) {
  return markdownPathClaims(content)
    .slice(0, Math.max(1, Number(limit) || 80))
    .map((item) => ({ path: item.path, source: String(source || "") }));
}

function normalizedOutputEvidence(value = "") {
  return String(value || "")
    .replace(/\x1b\[[0-9;]*m/g, "")
    .split(/\r?\n/)
    .map((line) => line.trimEnd())
    .join("\n")
    .trim();
}

function markdownOutputClaims(content = "") {
  const claims = [];
  const pattern = /(?:^|\n)\s*(?:command\s+output|output|stdout|result|输出|結果|结果)\s*:?\s*\n```(?:text|plaintext|console|terminal)?\s*\n([\s\S]*?)```/gim;
  for (const match of String(content || "").matchAll(pattern)) {
    const output = normalizedOutputEvidence(match[1]);
    if (output.length >= 8) claims.push({ output, preview: compact(output, 240) });
  }
  return claims;
}

function hasObservedRunCommandResult(payload = {}) {
  if (!payload || typeof payload !== "object" || payload.blocked) return false;
  if (String(payload.toolName || payload.name || "") !== "run_command") return false;
  return (
    Number.isInteger(payload.exitCode) ||
    Object.prototype.hasOwnProperty.call(payload, "stdout") ||
    Object.prototype.hasOwnProperty.call(payload, "stderr")
  );
}

function runtimeOutputEvidence({ events = [], state = {} } = {}) {
  const outputs = [];
  const consume = (payload = {}) => {
    if (!hasObservedRunCommandResult(payload)) return;
    const output = normalizedOutputEvidence(payload.stdout || payload.result || "");
    if (output) outputs.push(output);
  };
  for (const event of Array.isArray(events) ? events : []) {
    if (event?.type === "tool.completed") consume(event.data);
  }
  for (const message of Array.isArray(state?.messages) ? state.messages : []) {
    if (message?.role !== "tool") continue;
    try {
      consume(JSON.parse(message.content || "{}"));
    } catch {
      // Ignore malformed historical tool messages.
    }
  }
  return outputs;
}

function evidenceExcludedPathKeys({ events = [], state = {}, explicitPaths = [], commandCwd = process.cwd() } = {}) {
  const excluded = new Set();
  const addPath = (value = "", cwd = commandCwd) => {
    for (const key of pathComparisonKeys(value, cwd)) excluded.add(key);
  };
  const addChange = (change = {}, cwd = commandCwd) => {
    if (!change || typeof change !== "object") return;
    addPath(change.path || change.file || "", change.commandCwd || cwd);
    addPath(change.newPath || change.outputPath || change.artifactPath || "", change.commandCwd || cwd);
  };
  const consumeToolPayload = (payload = {}, cwd = commandCwd) => {
    if (!payload || typeof payload !== "object" || payload.ok === false || payload.blocked) return;
    const toolName = String(payload.toolName || payload.name || "");
    const hasChanges = payload.change || (Array.isArray(payload.changes) && payload.changes.length);
    if (!["write_file", "apply_patch"].includes(toolName) && !hasChanges) return;
    const payloadCwd = payload.commandCwd || cwd;
    addPath(payload.path || payload.args?.path || "", payloadCwd);
    addChange(payload.change, payloadCwd);
    for (const change of Array.isArray(payload.changes) ? payload.changes : []) addChange(change, payloadCwd);
  };

  for (const item of Array.isArray(explicitPaths) ? explicitPaths : []) addPath(item);
  for (const event of Array.isArray(events) ? events : []) {
    if (event?.type === "file.changed") addChange(event.data, event?.data?.commandCwd || commandCwd);
    if (event?.type === "tool.completed") consumeToolPayload(event.data);
  }
  for (const message of Array.isArray(state?.messages) ? state.messages : []) {
    if (message?.role !== "tool") continue;
    try {
      consumeToolPayload(JSON.parse(message.content || "{}"));
    } catch {
      // Ignore malformed historical tool messages.
    }
  }
  return excluded;
}

function sourceEvidenceCommands({ events = [], state = {}, excludedPaths = [], commandCwd = process.cwd() } = {}) {
  const excluded = evidenceExcludedPathKeys({
    events,
    state,
    explicitPaths: excludedPaths,
    commandCwd,
  });
  const commands = new Map();
  const addCommand = (item, source = "") => {
    if (!item?.signature || commands.has(item.signature)) return;
    commands.set(item.signature, {
      signature: item.signature,
      command: String(item.claim || "").trim(),
      source: String(source || ""),
    });
  };
  const addMarkdownCommands = (content = "", source = "") => {
    for (const item of markdownCommandClaims(content)) addCommand(item, source);
  };
  const addRetainedCommands = (items = [], fallbackSource = "") => {
    for (const item of Array.isArray(items) ? items : []) {
      const command = String(item?.command || item?.claim || "").trim();
      const signature = String(item?.signature || commandSignature(command)).trim();
      if (signature && command) {
        addCommand({ claim: command, signature }, item?.source || fallbackSource);
      }
    }
  };
  const addShellCommands = (content = "", source = "runtime") => {
    for (const line of shellLogicalLines(content)) {
      for (const segment of shellCommandSegments(line)) {
        const signature = commandSignature(segment);
        if (signature) addCommand({ claim: segment, signature }, source);
      }
    }
  };
  const consume = (payload = {}) => {
    if (!payload || typeof payload !== "object" || payload.blocked) return;
    const toolName = String(payload.toolName || payload.name || "");
    const observedRunCommand = hasObservedRunCommandResult(payload);
    if (payload.ok === false && !observedRunCommand) return;
    const payloadPath = payload.path || payload.args?.path || "";
    const payloadPathKeys = pathComparisonKeys(payloadPath, commandCwd);
    if (toolName === "read_file" && payloadPath && !payloadPathKeys.some((key) => excluded.has(key))) {
      addRetainedCommands(payload.commandEvidence, payloadPath);
      addMarkdownCommands(payload.content || payload.contentPreview || "", payloadPath);
    }
    if (toolName === "run_command") {
      addShellCommands(payload.args?.command || "", "observed runtime command");
      if (payload.ok === false) return;
      const sourcePaths = readOnlyCommandSourcePaths(payload.args?.command || "", commandCwd);
      const sourceIsExcluded = sourcePaths.some((sourcePath) =>
        pathComparisonKeys(sourcePath, commandCwd).some((key) => excluded.has(key))
      );
      if (
        sourcePaths.length &&
        !sourceIsExcluded &&
        isPureReadOnlySourceDisplayCommand(payload.args?.command || "")
      ) {
        addMarkdownCommands(
          payload.stdout || payload.result || "",
          `read-only command output: ${sourcePaths.join(", ")}`
        );
      }
    }
  };
  for (const event of Array.isArray(events) ? events : []) {
    if (event?.type === "tool.completed") consume(event.data);
  }
  for (const message of Array.isArray(state?.messages) ? state.messages : []) {
    if (message?.role !== "tool") continue;
    try {
      consume(JSON.parse(message.content || "{}"));
    } catch {
      // Ignore malformed historical tool messages.
    }
  }
  return commands;
}

function pathComparisonKeys(value = "", commandCwd = process.cwd()) {
  const cleaned = cleanPathToken(value).replace(/\/+$/, "");
  if (!cleaned) return [];
  const keys = new Set([cleaned]);
  if (!/^\$\{?[A-Za-z_]/.test(cleaned)) {
    try {
      keys.add(resolveContractPath(commandCwd, cleaned).replace(/\/+$/, ""));
    } catch {
      // Preserve the literal key when a platform-specific path cannot resolve.
    }
  }
  return [...keys];
}

function pathTemplateSegments(value = "") {
  return cleanPathToken(value)
    .replace(/\\/g, "/")
    .replace(/\/+$/, "")
    .split("/")
    .filter(Boolean)
    .map((segment) =>
      segment
        .replace(/<[^>]+>/g, "*")
        .replace(/\b(?:RUN_NAME|SONG(?:_ID)?|VIDEO(?:_ID)?|PAGE_ID|THREAD_URL|INPUT_AUDIO|TARGET_LINES|SHA256|PROMPT|YYYY(?:-MM(?:-DD)?)?)\b/g, "*")
        .replace(/\*+/g, "*")
    );
}

function pathTemplateSegmentCompatible(left = "", right = "") {
  if (left === right) return true;
  if (!left.includes("*") && !right.includes("*")) return false;
  const toPattern = (value) =>
    new RegExp(`^${String(value).replace(/[.+?^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".+")}$`);
  return toPattern(left).test(right.replace(/\*/g, "placeholder")) ||
    toPattern(right).test(left.replace(/\*/g, "placeholder"));
}

function pathTemplateRangeCompatible(left = [], right = []) {
  if (left.length !== right.length) return false;
  return left.every((segment, index) => pathTemplateSegmentCompatible(segment, right[index]));
}

function pathTemplateIsSameParentOrSuffix(claim = "", evidence = "") {
  const claimSegments = pathTemplateSegments(claim);
  const evidenceSegments = pathTemplateSegments(evidence);
  if (!claimSegments.length || !evidenceSegments.length) return false;
  if (
    claimSegments.length <= evidenceSegments.length &&
    pathTemplateRangeCompatible(claimSegments, evidenceSegments.slice(0, claimSegments.length))
  ) return true;
  if (claimSegments.length <= evidenceSegments.length) {
    const suffix = evidenceSegments.slice(-claimSegments.length);
    if (pathTemplateRangeCompatible(claimSegments, suffix)) return true;
  }
  return false;
}

function readOnlyCommandSourcePaths(command = "", commandCwd = process.cwd()) {
  const sources = [];
  let activeDirectory = commandCwd;
  for (const line of shellLogicalLines(command)) {
    for (const segment of shellCommandSegments(line)) {
      const tokens = segment.match(/(?:[^\s"']+|"[^"]*"|'[^']*')+/g) || [];
      if (!tokens.length) continue;
      const first = unquoteShellToken(tokens[0]).toLowerCase();
      if (first === "cd") {
        const target = cleanPathToken(tokens[1] || "");
        if (target) activeDirectory = resolveContractPath(activeDirectory, target);
        continue;
      }
      if (!["cat", "head", "sed", "tail"].includes(first)) continue;
      for (let index = 1; index < tokens.length; index += 1) {
        const token = cleanPathToken(tokens[index]);
        if (!token || token.startsWith("-") || /^[0-9,+$]+[a-z]*$/i.test(token)) continue;
        if (first === "sed" && /^\d+(?:,\d+)?[a-z]$/i.test(token)) continue;
        if (!looksLikePathClaim(token)) continue;
        sources.push(resolveContractPath(activeDirectory, token));
      }
    }
  }
  return [...new Set(sources)];
}

function isPureReadOnlySourceDisplayCommand(command = "") {
  let sawReader = false;
  for (const line of shellLogicalLines(command)) {
    for (const segment of shellCommandSegments(line)) {
      const tokens = segment.match(/(?:[^\s"']+|"[^"]*"|'[^']*')+/g) || [];
      if (!tokens.length) continue;
      const first = unquoteShellToken(tokens[0]).toLowerCase();
      if (first === "cd") continue;
      if (!["cat", "head", "sed", "tail"].includes(first)) return false;
      if (/(?:^|\s)(?:>|>>|\d+>)/.test(segment)) return false;
      sawReader = true;
    }
  }
  return sawReader;
}

function resolveEvidenceEntryPath(rootPath = "", entryPath = "") {
  const root = String(rootPath || ".");
  const entry = String(entryPath || "").replace(/^\.\//, "");
  if (!entry) return root;
  if (path.isAbsolute(entry)) return entry;
  const rootBase = path.basename(path.normalize(root));
  if (entry === rootBase || entry.startsWith(`${rootBase}/`)) {
    return path.join(path.dirname(root), entry);
  }
  return path.join(root, entry);
}

function sourceEvidencePaths({ events = [], state = {}, contract = {}, commandCwd = process.cwd() } = {}) {
  const excluded = evidenceExcludedPathKeys({
    events,
    state,
    explicitPaths: contract.exactOutputPaths || [],
    commandCwd,
  });
  const paths = new Map();
  const addPath = (value = "", source = "", { allowExcludedDirect = false } = {}) => {
    const cleaned = cleanPathToken(value);
    if (!cleaned) return;
    const keys = pathComparisonKeys(cleaned, commandCwd);
    if (!allowExcludedDirect && keys.some((key) => excluded.has(key))) return;
    const canonical = keys[keys.length - 1] || cleaned;
    if (!paths.has(canonical)) paths.set(canonical, { path: cleaned, source: String(source || "") });
    for (const key of keys) {
      if (!paths.has(key)) paths.set(key, { path: cleaned, source: String(source || "") });
    }
  };
  const addMarkdownPaths = (content = "", source = "") => {
    for (const item of markdownPathClaims(content)) addPath(item.path, source);
    for (const match of String(content || "").matchAll(/https?:\/\/[^\s"'`<>]+/gi)) {
      try {
        const pathname = new URL(match[0]).pathname;
        if (pathname && pathname !== "/") addPath(pathname, source || "inspected URL");
      } catch {
        // Ignore malformed URL fragments in inspected text.
      }
    }
  };
  const addSingleDirectoryListing = (command = "", stdout = "") => {
    const segments = shellLogicalLines(command).flatMap((line) => shellCommandSegments(line));
    const listings = segments.filter((segment) => /^\s*ls(?:\s|$)/i.test(segment));
    if (listings.length !== 1) return;
    const tokens = listings[0].match(/(?:[^\s"']+|"[^"]*"|'[^']*')+/g) || [];
    const targetToken = [...tokens.slice(1)].reverse().find((token) => !unquoteShellToken(token).startsWith("-"));
    const target = targetToken ? resolveContractPath(commandCwd, cleanPathToken(targetToken)) : commandCwd;
    for (const rawLine of String(stdout || "").split(/\r?\n/)) {
      const line = rawLine.trim();
      if (!line || /^total\s+\d+$/i.test(line) || line === "." || line === "..") continue;
      let name = line;
      if (/^[bcdlps-][rwxStTs-]{9}\s/.test(line)) {
        const fields = line.split(/\s+/);
        if (fields.length < 9) continue;
        name = fields.slice(8).join(" ").replace(/\s+->\s+.*$/, "");
      }
      if (!name || name.startsWith("===")) continue;
      addPath(path.join(target, name), `directory listing: ${target}`);
    }
  };
  const consume = (payload = {}) => {
    if (!payload || typeof payload !== "object" || payload.blocked) return;
    const toolName = String(payload.toolName || payload.name || "");
    if (payload.ok === false && !hasObservedRunCommandResult(payload)) return;
    const payloadPath = payload.path || payload.args?.path || "";
    const payloadPathKeys = pathComparisonKeys(payloadPath, commandCwd);
    const sourceIsExcluded = payloadPathKeys.some((key) => excluded.has(key));
    if (toolName === "read_file") {
      // Reading a generated or previously mutated file proves that exact path
      // exists. Its contents still cannot ground additional claims.
      addPath(payloadPath, `${toolName} result`, { allowExcludedDirect: true });
      if (sourceIsExcluded) return;
    } else if (["list_files", "search_files", "inspect_project"].includes(toolName)) {
      addPath(payloadPath, `${toolName} result`);
    }
    if (toolName === "read_file") {
      for (const item of Array.isArray(payload.pathEvidence) ? payload.pathEvidence : []) {
        addPath(item?.path, item?.source || payloadPath);
      }
      addMarkdownPaths(payload.content || payload.contentPreview || "", payloadPath);
    }
    if (toolName === "list_files") {
      for (const entry of Array.isArray(payload.entries) ? payload.entries : []) {
        const entryPath = String(entry?.path || "");
        addPath(resolveEvidenceEntryPath(payloadPath, entryPath), payloadPath);
      }
    }
    if (toolName === "search_files") {
      for (const result of Array.isArray(payload.results) ? payload.results : []) {
        const resultPath = String(result?.path || "");
        addPath(resolveEvidenceEntryPath(payloadPath, resultPath), payloadPath);
      }
    }
    if (toolName === "run_command") {
      for (const item of markdownPathClaims(`\`${String(payload.args?.command || "")}\``)) {
        addPath(item.path, "observed runtime command");
      }
      for (const match of String(payload.args?.command || "").matchAll(/https?:\/\/[^\s"']+/gi)) {
        try {
          const pathname = new URL(match[0]).pathname;
          if (pathname && pathname !== "/") addPath(pathname, "observed runtime URL");
        } catch {
          // Ignore malformed URL fragments in a shell command.
        }
      }
      addSingleDirectoryListing(payload.args?.command || "", payload.stdout || payload.result || "");
      const sourcePaths = readOnlyCommandSourcePaths(payload.args?.command || "", commandCwd);
      const sourceIsExcluded = sourcePaths.some((sourcePath) =>
        pathComparisonKeys(sourcePath, commandCwd).some((key) => excluded.has(key))
      );
      if (!sourceIsExcluded) {
        for (const item of pathClaimsFromSnippet(payload.stdout || payload.result || "")) {
          addPath(item, sourcePaths.length ? `read-only command output: ${sourcePaths.join(", ")}` : "observed runtime output");
        }
      }
    }
  };
  addPath(commandCwd, "runtime workspace");
  for (const root of contract.declaredSourceRoots || []) addPath(root, "task-declared source");
  for (const inputPath of contract.exactInputPaths || []) addPath(inputPath, "task-declared input");
  for (const event of Array.isArray(events) ? events : []) {
    if (event?.type === "tool.completed") consume(event.data);
  }
  for (const message of Array.isArray(state?.messages) ? state.messages : []) {
    if (message?.role !== "tool") continue;
    try {
      consume(JSON.parse(message.content || "{}"));
    } catch {
      // Ignore malformed historical tool messages.
    }
  }
  return paths;
}

function sourceScopeCoverage(contract = {}, { events = [], state = {}, commandCwd = process.cwd() } = {}) {
  const roots = unique([
    ...(contract.declaredSourceRoots || []),
    ...(contract.exactInputPaths || []),
  ]).map((rawPath) => ({
    rawPath,
    absolutePath: resolveContractPath(commandCwd, rawPath).replace(/\/+$/, ""),
  }));
  if (!roots.length) return { checked: false, missingSourceReads: [], missingSourceChecks: [] };
  const observedPayloads = [];
  const consume = (payload = {}) => {
    if (!payload || typeof payload !== "object" || payload.blocked) return;
    if (payload.ok === false && !hasObservedRunCommandResult(payload)) return;
    observedPayloads.push(payload);
  };
  for (const event of Array.isArray(events) ? events : []) {
    if (["tool.completed", "tool.failed"].includes(event?.type)) consume(event.data);
  }
  for (const message of Array.isArray(state?.messages) ? state.messages : []) {
    if (message?.role !== "tool") continue;
    try {
      consume(JSON.parse(message.content || "{}"));
    } catch {
      // Ignore malformed historical tool messages.
    }
  }
  const pathIsUnderRoot = (value = "", root) => {
    if (!value) return false;
    const absolute = resolveContractPath(commandCwd, value).replace(/\/+$/, "");
    return absolute === root.absolutePath || absolute.startsWith(`${root.absolutePath}${path.sep}`);
  };
  const commandCoversRoot = (command = "", root, { requireSubstantive = false } = {}) => {
    const text = String(command || "");
    if (!requireSubstantive) return text.includes(root.rawPath) || text.includes(root.absolutePath);
    let activeDirectory = commandCwd;
    for (const line of shellLogicalLines(text)) {
      for (const segment of shellCommandSegments(line)) {
        const cdMatch = segment.match(/^\s*\(?\s*cd\s+([^\s)]+)/i);
        if (cdMatch) {
          activeDirectory = resolveContractPath(activeDirectory, cleanPathToken(cdMatch[1]));
          continue;
        }
        if (!isSubstantiveRuntimeCheck(segment)) continue;
        const segmentMentionsRoot = segment.includes(root.rawPath) || segment.includes(root.absolutePath);
        const active = path.resolve(activeDirectory).replace(/\/+$/, "");
        if (segmentMentionsRoot || active === root.absolutePath || active.startsWith(`${root.absolutePath}${path.sep}`)) {
          return true;
        }
      }
    }
    return false;
  };
  const missingSourceReads = roots
    .filter((root) =>
      !observedPayloads.some((payload) => {
        const toolName = String(payload.toolName || payload.name || "");
        if (["read_file", "list_files", "search_files", "inspect_project"].includes(toolName)) {
          return pathIsUnderRoot(payload.path || payload.args?.path || "", root);
        }
        if (toolName === "run_command") {
          return commandCoversRoot(payload.args?.command || "", root);
        }
        return false;
      })
    )
    .map((root) => root.rawPath);
  const missingSourceChecks = contract.requiresPerSourceChecks
    ? roots
        .filter((root) =>
          !observedPayloads.some(
            (payload) =>
              String(payload.toolName || payload.name || "") === "run_command" &&
              commandCoversRoot(payload.args?.command || "", root, { requireSubstantive: true })
          )
        )
        .map((root) => root.rawPath)
    : [];
  return {
    checked: true,
    roots: roots.map((root) => root.rawPath),
    missingSourceReads,
    missingSourceChecks,
  };
}

function evaluateSourceGrounding(contract = {}, files = [], options = {}) {
  if (!contract.requiresSourceGrounding) {
    return { ok: true, checked: false, reason: "This task does not require source-grounded command auditing." };
  }
  const claims = files.flatMap((file) => (file.exists ? markdownCommandClaims(file.content) : []));
  const exactOutputKeys = new Set(
    (contract.exactOutputPaths || []).flatMap((item) => pathComparisonKeys(item, options.commandCwd))
  );
  const pathClaims = files
    .flatMap((file) => (file.exists ? markdownPathClaims(file.content) : []))
    .filter((item) => !pathComparisonKeys(item.path, options.commandCwd).some((key) => exactOutputKeys.has(key)));
  const outputClaims = files.flatMap((file) => (file.exists ? markdownOutputClaims(file.content) : []));
  const evidenceCommands = sourceEvidenceCommands({
    events: options.events,
    state: options.state,
    excludedPaths: contract.exactOutputPaths || [],
    commandCwd: options.commandCwd,
  });
  const evidenceCommandSignatures = [...evidenceCommands.keys()];
  const commandClaimIsGrounded = (signature = "") => {
    if (evidenceCommands.has(signature)) return true;
    if (String(signature).split(/\s+/).length < 2) return false;
    return evidenceCommandSignatures.some(
      (candidate) => candidate.startsWith(`${signature} `) || candidate.endsWith(` ${signature}`)
    );
  };
  const unsupportedCommandClaims = claims.filter((item) => !commandClaimIsGrounded(item.signature));
  const evidencePaths = sourceEvidencePaths({
    events: options.events,
    state: options.state,
    contract,
    commandCwd: options.commandCwd,
  });
  const uniqueEvidencePathValues = [
    ...new Set([...evidencePaths.values()].map((item) => cleanPathToken(item.path).replace(/\/+$/, ""))),
  ];
  const declaredRootPrefixes = (contract.declaredSourceRoots || [])
    .map((item) => resolveContractPath(options.commandCwd, item).replace(/\/+$/, ""))
    .filter(Boolean);
  const sourceRelativeClaim = (cleaned = "") => {
    const resolved = resolveContractPath(options.commandCwd, cleaned).replace(/\/+$/, "");
    for (const root of declaredRootPrefixes) {
      if (resolved === root) return "";
      if (resolved.startsWith(`${root}${path.sep}`)) return resolved.slice(root.length + 1);
    }
    const firstSegment = pathTemplateSegments(cleaned)[0] || "";
    const root = declaredRootPrefixes.find((item) => path.basename(item) === firstSegment);
    return root ? pathTemplateSegments(cleaned).slice(1).join("/") : "";
  };
  const uniqueEvidenceBasenames = new Map();
  for (const candidate of uniqueEvidencePathValues) {
    const basename = path.basename(cleanPathToken(candidate).replace(/\/+$/, ""));
    if (!basename) continue;
    uniqueEvidenceBasenames.set(basename, Number(uniqueEvidenceBasenames.get(basename) || 0) + 1);
  }
  const pathClaimIsGrounded = (item) => {
    if (pathComparisonKeys(item.path, options.commandCwd).some((key) => evidencePaths.has(key))) return true;
    const cleaned = cleanPathToken(item.path).replace(/\/+$/, "");
    const segments = cleaned.split("/").filter(Boolean);
    if (segments.length === 1) {
      return uniqueEvidencePathValues.some(
        (candidate) => path.basename(cleanPathToken(candidate).replace(/\/+$/, "")) === cleaned
      );
    }
    if (
      PATH_CLAIM_EXTENSIONS.has((path.extname(cleaned).slice(1) || "").toLowerCase()) &&
      uniqueEvidenceBasenames.get(path.basename(cleaned)) === 1
    ) return true;
    if (cleaned.startsWith("../") || cleaned.startsWith("./")) return false;
    const claimedAbsolute = resolveContractPath(options.commandCwd, cleaned).replace(/\/+$/, "");
    if (
      uniqueEvidencePathValues.some((candidate) => {
        const candidateAbsolute = resolveContractPath(options.commandCwd, candidate).replace(/\/+$/, "");
        return candidateAbsolute.startsWith(`${claimedAbsolute}${path.sep}`) ||
          pathTemplateIsSameParentOrSuffix(cleaned, candidate);
      })
    ) return true;
    const relativeToDeclaredRoot = sourceRelativeClaim(cleaned);
    if (
      relativeToDeclaredRoot &&
      uniqueEvidencePathValues.some((candidate) => pathTemplateIsSameParentOrSuffix(relativeToDeclaredRoot, candidate))
    ) return true;
    const suffix = `/${cleaned}`;
    return uniqueEvidencePathValues.filter((candidate) => candidate.endsWith(suffix)).length === 1;
  };
  const unsupportedPathClaims = pathClaims.filter((item) => !pathClaimIsGrounded(item));
  const runtimeOutputs = runtimeOutputEvidence(options);
  const unsupportedOutputClaims = outputClaims.filter(
    (item) => !runtimeOutputs.some((output) => output.includes(item.output))
  );
  const scopeCoverage = sourceScopeCoverage(contract, options);
  const commandGroups = new Map();
  for (const item of evidenceCommands.values()) {
    const source = String(item.source || "unknown");
    if (!commandGroups.has(source)) commandGroups.set(source, []);
    commandGroups.get(source).push(item);
  }
  const groundedCommandExamples = [];
  while (groundedCommandExamples.length < 32 && [...commandGroups.values()].some((items) => items.length)) {
    for (const items of commandGroups.values()) {
      const item = items.shift();
      if (item) groundedCommandExamples.push(item);
      if (groundedCommandExamples.length >= 32) break;
    }
  }
  const pathGroups = new Map();
  for (const item of new Map([...evidencePaths.values()].map((entry) => [entry.path, entry])).values()) {
    const source = String(item.source || "unknown");
    if (!pathGroups.has(source)) pathGroups.set(source, []);
    pathGroups.get(source).push(item);
  }
  const groundedPathExamples = [];
  while (groundedPathExamples.length < 32 && [...pathGroups.values()].some((items) => items.length)) {
    for (const items of pathGroups.values()) {
      const item = items.shift();
      if (item) groundedPathExamples.push(item);
      if (groundedPathExamples.length >= 32) break;
    }
  }
  return {
    ok:
      unsupportedCommandClaims.length === 0 &&
      unsupportedPathClaims.length === 0 &&
      unsupportedOutputClaims.length === 0 &&
      scopeCoverage.missingSourceReads.length === 0 &&
      scopeCoverage.missingSourceChecks.length === 0,
    checked: true,
    claims,
    pathClaims,
    outputClaims,
    unsupportedCommandClaims,
    unsupportedPathClaims,
    unsupportedOutputClaims,
    groundedCommandExamples,
    groundedPathExamples,
    ...scopeCoverage,
    reason: [
      unsupportedCommandClaims.length
        ? `Command claims were not found in inspected source/help/runtime evidence: ${unsupportedCommandClaims
            .map((item) => item.signature)
            .join(", ")}.`
        : "",
      unsupportedPathClaims.length
        ? `Path claims were not found in the task, inspected source, file listings, or observed runtime commands: ${unsupportedPathClaims
            .map((item) => item.path)
            .join(", ")}.`
        : "",
      unsupportedOutputClaims.length
        ? `Claimed command output was not present in observed runtime stdout: ${unsupportedOutputClaims
            .map((item) => item.preview)
            .join(" | ")}.`
        : "",
      scopeCoverage.missingSourceReads.length
        ? `No observed source inspection covered: ${scopeCoverage.missingSourceReads.join(", ")}.`
        : "",
      scopeCoverage.missingSourceChecks.length
        ? `No observed substantive read-only check covered: ${scopeCoverage.missingSourceChecks.join(", ")}.`
        : "",
    ].filter(Boolean).join(" ") || "Every nonstandard command, path, and command-output claim is grounded in inspected evidence.",
  };
}

const MAX_COPY_VERIFICATION_BYTES = 64 * 1024 * 1024;

// A bounded native CLI observation, not a retained-descriptor sandbox or a
// transaction with an external writer. Never return file contents or open a
// secret/outside/special path merely because a model mentioned a copy.
function copyFileDigest(commandCwd, rawPath, { readOnlyRoots = [], destination = false, literalReplacement = null } = {}) {
  try {
    if (!Number.isInteger(fs.constants.O_NOFOLLOW) || !Number.isInteger(fs.constants.O_NONBLOCK)) return null;
    if (isSensitiveWorkspacePath(rawPath)) return null;
    const absolute = resolveContractPath(commandCwd, rawPath), canonical = fs.realpathSync(absolute);
    if (isSensitiveWorkspacePath(canonical)) return null;
    const roots = [];
    for (const [index, root] of [commandCwd, ...(destination ? [] : readOnlyRoots)].entries()) {
      try {
        const name = path.resolve(root), real = fs.realpathSync(name), stat = fs.statSync(real, { bigint: true });
        if (index === 0 && !stat.isDirectory()) return null;
        const relative = path.relative(real, canonical);
        if ((stat.isDirectory() && relative !== ".." && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative)) || (stat.isFile() && canonical === real)) roots.push({ name, real, dev: stat.dev, ino: stat.ino });
      } catch (error) {
        if (index === 0 || !["ENOENT", "ENOTDIR", "EACCES", "EPERM", "ELOOP"].includes(error.code)) return null;
      }
    }
    if (!roots.length) return null;
    const identity = stat => [stat.dev, stat.ino, stat.uid, stat.gid, stat.mode, stat.nlink, stat.size, stat.mtimeNs, stat.ctimeNs].map(String).join(":");
    const before = fs.lstatSync(absolute, { bigint: true });
    if (!before.isFile() || destination && before.nlink !== 1n || before.size > BigInt(MAX_COPY_VERIFICATION_BYTES)) return null;
    const fd = fs.openSync(canonical, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
    try {
      const opened = fs.fstatSync(fd, { bigint: true });
      if (!opened.isFile() || identity(before) !== identity(opened)) return null;
      const hash = crypto.createHash("sha256"), chunk = Buffer.alloc(64 * 1024);
      const textChunks = literalReplacement && opened.size <= 220000n ? [] : null;
      let remaining = Number(opened.size);
      while (remaining) {
        const count = fs.readSync(fd, chunk, 0, Math.min(chunk.length, remaining), null);
        if (!count) return null;
        hash.update(chunk.subarray(0, count));if (textChunks) textChunks.push(Buffer.from(chunk.subarray(0, count)));remaining -= count;
      }
      let derivedSha256 = null;
      if (textChunks) {
        const bytes = Buffer.concat(textChunks), text = bytes.toString("utf8"), { search, replace } = literalReplacement;
        const index = text.indexOf(search);
        if (Buffer.from(text, "utf8").equals(bytes) && index >= 0 && text.indexOf(search, index + search.length) < 0) {
          const derived = Buffer.from(text.slice(0, index) + replace + text.slice(index + search.length), "utf8");
          if (derived.length <= 220000) derivedSha256 = crypto.createHash("sha256").update(derived).digest("hex");
        }
      }
      if (identity(fs.fstatSync(fd, { bigint: true })) !== identity(opened) || identity(fs.lstatSync(absolute, { bigint: true })) !== identity(opened) || fs.realpathSync(absolute) !== canonical) return null;
      for (const root of roots) {
        const stat = fs.statSync(root.name, { bigint: true });
        if (fs.realpathSync(root.name) !== root.real || stat.dev !== root.dev || stat.ino !== root.ino) return null;
      }
      const isCurrent = () => {
        try {
          return identity(fs.lstatSync(absolute, { bigint: true })) === identity(opened) && fs.realpathSync(absolute) === canonical && roots.every(root => {
            const stat = fs.statSync(root.name, { bigint: true });
            return fs.realpathSync(root.name) === root.real && stat.dev === root.dev && stat.ino === root.ino;
          });
        } catch { return false; }
      };
      return { sha256: hash.digest("hex"), bytes: Number(opened.size), dev: String(opened.dev), ino: String(opened.ino), isCurrent, ...(literalReplacement ? { derivedSha256 } : {}) };
    } finally { fs.closeSync(fd); }
  } catch { return null; }
}

function copySnapshotBeforePublication(pair, { commandCwd, events, state, derivedSource = null }) {
  const samePath = (a, b) => resolveContractPath(commandCwd, a) === resolveContractPath(commandCwd, b);
  const revision = Number(state.meta?.goalContract?.revision || 0);
  if (!Number.isSafeInteger(revision) || revision <= 0) return null;
  const taskGoal = String(state.meta?.goalContract?.taskGoal || state.goal || "").trim();
  const taskHash = taskGoal ? crypto.createHash("sha256").update(taskGoal).digest("hex") : null;
  const mutations = state.meta?.projectVerification?.mutationHistory || [];
  let sourceHash = null, sourceRevision = 0, receipt = null, originalSource = null, sourceMutationSeen = false, destinationPending = false;
  for (const event of events) {
    const data = event.data || {};
    if (event.type === "conversation.continued" && data.preservesTaskBoundary !== true) {
      sourceHash = null;sourceRevision = 0;receipt = null;originalSource = null;sourceMutationSeen = false;destinationPending = false;
      continue;
    }
    // This controller-owned event denotes atomic rejection before dispatch;
    // it is not evidence that an unknown tool changed the original source.
    if (event.type === "tool.failed" && data.toolName === "tool_call_batch" && data.blocked === true && data.category === "tool-contract-violation") continue;
    const file = data.path || data.args?.path || "";
    // Started/failed events do not all carry a goal revision. They cannot grant
    // evidence, but must invalidate a prior observation before another publish.
    if (["tool.started", "tool.failed"].includes(event.type)) {
      const unknownMutator = !["read_file", "write_file", "apply_patch", "list_files", "search_files", "inspect_project", "finish"].includes(data.toolName);
      if (samePath(file, pair.sourcePath) || unknownMutator) sourceHash = null;
      if (unknownMutator || ["write_file", "apply_patch"].includes(data.toolName) && samePath(file, pair.sourcePath)) sourceMutationSeen = true;
      if (unknownMutator || ["write_file", "apply_patch"].includes(data.toolName) && samePath(file, pair.destinationPath)) {
        const authorizedEdit = pair.destinationMayChange && receipt?.publicationHash && !unknownMutator && event.type === "tool.started";
        if (!authorizedEdit) receipt = null;
        destinationPending = Boolean(authorizedEdit);
      }
    }
    if (!Number.isSafeInteger(data.goalRevision) || data.goalRevision <= 0 || data.goalRevision > revision) continue;
    if (event.type !== "tool.completed" || data.ok !== true || data.blocked) continue;
    const name = data.toolName;
    const hash = name === "read_file" ? data.sha256 : data.change?.afterHash;
    if (!["read_file", "write_file", "apply_patch"].includes(name) || !/^[a-f0-9]{64}$/.test(hash || "")) continue;
    if (samePath(file, pair.sourcePath)) {
      if (name !== "read_file") sourceMutationSeen = true;
      sourceHash = hash;sourceRevision = data.goalRevision;
      if (!sourceMutationSeen && !originalSource) originalSource = { hash, revision: sourceRevision };
    }
    if (["write_file", "apply_patch"].includes(name) && samePath(file, pair.destinationPath)) {
      if (name === "write_file" && data.copiedFrom && samePath(data.copiedFrom.path, pair.sourcePath) && /^[a-f0-9]{64}$/.test(data.copiedFrom.sha256 || "")) {
        sourceHash = data.copiedFrom.sha256;sourceRevision = data.goalRevision;
        if (!sourceMutationSeen && !originalSource) originalSource = { hash: sourceHash, revision: sourceRevision };
      }
      // A backup requested before an edit binds the original observed bytes,
      // even if publication is delayed. A later edit/read/copy receipt cannot
      // redefine that snapshot. Explicit edit-then-copy instead binds the latest.
      const expected = pair.sourceEditBeforeCopy ? { hash: sourceHash, revision: sourceRevision } : originalSource;
      const expectedRevision = expected?.revision;
      const matchingMutations = Number.isSafeInteger(data.projectMutationRevision) && data.projectMutationRevision > 0
        ? mutations.filter(item => item.revision === data.projectMutationRevision && item.goalRevision === data.goalRevision && item.paths?.some(value => samePath(value, pair.destinationPath))) : [];
      const mutation = matchingMutations.length === 1 ? matchingMutations[0] : null;
      const sourceEntry = state.meta?.goalContract?.history?.find(item => item.revision === expectedRevision);
      const sourceTaskHash = sourceEntry?.taskHash || (sourceEntry?.kind === "initial" ? sourceEntry.hash : null);
      const sourceBound = expectedRevision === revision || sourceTaskHash === taskHash && currentGoalRevisionBelongsToActiveTask(state, { goalRevision: expectedRevision, taskHash });
      const nativeChange = !pair.destinationMayChange || data.change?.ok === true && samePath(data.change.path, pair.destinationPath) && data.change.contentSha256 === hash;
      const owned = nativeChange && expected?.hash && sourceBound && mutation && taskHash && mutation.taskHash === taskHash && currentGoalRevisionBelongsToActiveTask(state, mutation);
      if (!pair.destinationMayChange) receipt = owned ? { sourceHash: expected.hash, destinationHash: hash } : null;
      else if (owned && derivedSource?.sha256 === expected.hash && derivedSource.derivedSha256 === hash) {
        // Whole-file equality to the host-requested deterministic derivation
        // proves a combined copy/customize write without inventing an earlier
        // physical copy phase. No source text is returned or persisted here.
        receipt = { sourceHash: expected.hash, publicationHash: hash, destinationHash: hash, lastMutationRevision: mutation.revision, edited: true, derivation: "literal-replacement" };
      } else if (owned && hash === expected.hash) {
        // Establish the actual byte-copy phase. A final customized file alone,
        // or a model claim that a copy happened, cannot establish this receipt.
        receipt = { sourceHash: expected.hash, publicationHash: hash, destinationHash: hash, lastMutationRevision: mutation.revision, edited: false };
      } else if (owned && receipt?.publicationHash && data.change?.beforeHash === receipt.destinationHash && mutation.revision > receipt.lastMutationRevision) {
        receipt = { ...receipt, destinationHash: hash, lastMutationRevision: mutation.revision, edited: hash !== receipt.publicationHash };
      } else receipt = null;
      destinationPending = false;
    }
  }
  return destinationPending ? null : receipt;
}

function evaluateExactCopies(contract, { commandCwd, readOnlyRoots, events, state }) {
  const issues = [], receipts = [], observations = [];
  if (contract.copyRequirementsOverflow) issues.push({ reason: "copy-operand-limit" });
  for (const pair of contract.exactCopyRequirements || []) {
    const source = pair.sourceMayChange ? null : copyFileDigest(commandCwd, pair.sourcePath, { readOnlyRoots, literalReplacement: pair.destinationReplacement || null });
    const snapshot = pair.sourceMayChange || pair.destinationMayChange ? copySnapshotBeforePublication(pair, { commandCwd, events, state, derivedSource: source }) : null;
    const destination = copyFileDigest(commandCwd, pair.destinationPath, { destination: true });
    let alias = resolveContractPath(commandCwd, pair.sourcePath) === resolveContractPath(commandCwd, pair.destinationPath);
    try { alias ||= fs.realpathSync(resolveContractPath(commandCwd, pair.sourcePath)) === fs.realpathSync(resolveContractPath(commandCwd, pair.destinationPath)); } catch { /* Missing paths remain unverified below. */ }
    const reason = alias || source && destination && source.dev === destination.dev && source.ino === destination.ino ? "copy-source-destination-alias"
      : !destination || (pair.sourceMayChange ? !snapshot : !source) || pair.destinationMayChange && !snapshot?.publicationHash ? "copy-bytes-unverified"
      : pair.destinationMayChange && !snapshot.edited ? "copy-edit-unverified"
      : pair.destinationMayChange ? (snapshot.derivation !== "literal-replacement" && snapshot.sourceHash !== snapshot.publicationHash || !pair.sourceMayChange && source.sha256 !== snapshot.sourceHash || destination.sha256 !== snapshot.destinationHash || source?.derivedSha256 && destination.sha256 !== source.derivedSha256 ? "copy-snapshot-mismatch" : null)
      : pair.sourceMayChange ? (snapshot.sourceHash !== snapshot.destinationHash || destination.sha256 !== snapshot.destinationHash ? "copy-snapshot-mismatch" : null)
      : source.sha256 !== destination.sha256 ? "copy-bytes-mismatch" : null;
    if (reason) issues.push({ ...pair, reason });
    else {
      const receipt = { ...pair, sha256: destination.sha256, bytes: destination.bytes, ...(pair.destinationMayChange ? snapshot.derivation ? { derivation: snapshot.derivation, derivedFromSha256: snapshot.sourceHash } : { copiedSha256: snapshot.publicationHash } : {}) };
      receipts.push(receipt); observations.push({ pair, source, destination, receipt });
    }
  }
  // Recheck after both operands and all requested pairs have been observed.
  // This detects ordinary concurrent drift; it is not a filesystem transaction.
  for (const observation of observations) if (!observation.destination.isCurrent() || observation.source && !observation.source.isCurrent()) {
    issues.push({ ...observation.pair, reason: "copy-observation-changed" });
    receipts.splice(receipts.indexOf(observation.receipt), 1);
  }
  return { ok: issues.length === 0, checked: Boolean(contract.exactCopyRequirements?.length || contract.copyRequirementsOverflow), issues, receipts, maxFileBytes: MAX_COPY_VERIFICATION_BYTES };
}

// The generic source-repair no-op guard ignores newline/whitespace changes.
// A byte-copy contract can require exactly those changes. Admit only a complete
// current destination anchor and a replacement hashing to its proven source.
export function exactCopyPatchChangesRequiredBytes(contract, { commandCwd, readOnlyRoots = [], events = [], state = {}, args = {} }) {
  if (typeof args.path !== "string" || typeof args.search !== "string" || typeof args.replace !== "string" || Buffer.byteLength(args.replace) > MAX_COPY_VERIFICATION_BYTES) return false;
  const pairs = (contract.exactCopyRequirements || []).filter(pair => resolveContractPath(commandCwd, pair.destinationPath) === resolveContractPath(commandCwd, args.path));
  if (!pairs.length || contract.copyRequirementsOverflow) return false;
  const destination = copyFileDigest(commandCwd, args.path, { destination: true });
  const digest = value => crypto.createHash("sha256").update(value).digest("hex");
  if (!destination || digest(args.search) !== destination.sha256 || Buffer.byteLength(args.search) !== destination.bytes || digest(args.replace) === destination.sha256) return false;
  const sources = [];
  for (const pair of pairs) {
    if (resolveContractPath(commandCwd, pair.sourcePath) === resolveContractPath(commandCwd, args.path)) return false;
    const source = pair.sourceMayChange ? null : copyFileDigest(commandCwd, pair.sourcePath, { readOnlyRoots });
    const snapshot = pair.sourceMayChange ? copySnapshotBeforePublication(pair, { commandCwd, events, state }) : null;
    const expected = pair.sourceMayChange ? snapshot?.sourceHash : source?.sha256;
    if (!expected || digest(args.replace) !== expected || source && source.dev === destination.dev && source.ino === destination.ino) return false;
    if (source) sources.push(source);
  }
  return destination.isCurrent() && sources.every(source => source.isCurrent());
}

function evaluateExplicitInputReads(contract, { events = [], state = {}, commandCwd = process.cwd() }) {
  const required = unique(contract.requiredInputReadPaths || []), observed = new Set();
  const remember = value => { for (const key of pathComparisonKeys(value, commandCwd)) observed.add(key); };
  const consume = payload => {
    if (!payload || payload.ok !== true || payload.blocked) return;
    const tool = payload.toolName || payload.name;
    if (tool === "read_file" && /^[a-f0-9]{64}$/u.test(payload.sha256 || "") &&
        Number.isSafeInteger(payload.bytes) && payload.bytes >= 0 && typeof payload.content === "string") {
      remember(payload.path || payload.args?.path || "");
    } else if (tool === "run_command" && payload.exitCode === 0 && typeof payload.stdout === "string" && payload.stdout.trim()) {
      const command = String(payload.args?.command || ""), sequence = parseTopLevelShellSequence(command);
      if (hasActiveShellExpansion(command) || sequence.openQuote || sequence.trailingEscape || sequence.trailingSeparator ||
          !sequence.separators.every(separator => separator === "&&") || !isPureReadOnlySourceDisplayCommand(command)) return;
      // sed can execute programs/write files through its expression language.
      // Only literal cat/head/tail displays qualify here; other readers keep
      // their ordinary tool support but need an explicit read_file receipt.
      if (sequence.commands.some(segment => !["cd", "cat", "head", "tail"].includes(unquoteShellToken(tokenizeShellWords(segment)[0] || "")))) return;
      for (const value of readOnlyCommandSourcePaths(command, commandCwd)) remember(value);
    }
  };
  for (const event of events) if (event?.type === "tool.completed") consume(event.data);
  for (const message of state.messages || []) {
    if (message?.role !== "tool") continue;
    try { consume(JSON.parse(message.content || "{}")); } catch { /* Malformed history is not read evidence. */ }
  }
  const missing = required.filter(value => !pathComparisonKeys(value, commandCwd).some(key => observed.has(key)));
  return { checked: required.length > 0, ok: missing.length === 0, missingInputReads: missing };
}

export function evaluateScsSemanticContract(
  contract = {},
  { commandCwd = process.cwd(), events = [], state = {}, readOnlyRoots = [] } = {}
) {
  const inputReads = evaluateExplicitInputReads(contract, { commandCwd, events, state });
  if (!inputReads.ok) return { ok: false, checked: true, inputReads, missingSourceReads: [...inputReads.missingInputReads],
    reason: `Requested input reads are missing: ${inputReads.missingInputReads.join(", ")}` };
  const savedEdit = contract.savedTextEditReadback;
  if (savedEdit) {
    if (!hasSavedEditReadbackEvents(savedEdit, events, state)) return { ok: false, checked: true,
      reason: `Verifying the edit requires its recorded patch and a complete read_file of ${savedEdit.path} in this turn.` };
    const current = copyFileDigest(commandCwd, savedEdit.path, { destination: true });
    if (current?.sha256 !== savedEdit.after || !current.isCurrent()) return { ok: false, checked: true,
      reason: `The current bytes of ${savedEdit.path} could not be verified against the saved correction.` };
  }
  const exactOutputPaths = Array.isArray(contract.exactOutputPaths) ? contract.exactOutputPaths : [];
  const requiredTextTerms = Array.isArray(contract.requiredTextTerms) ? contract.requiredTextTerms : [];
  const requiredExecutableTerms = Array.isArray(contract.requiredExecutableTerms)
    ? contract.requiredExecutableTerms
    : [];
  const forbiddenTextTerms = Array.isArray(contract.forbiddenTextTerms) ? contract.forbiddenTextTerms : [];
  const projectTestVerification = evaluateProjectTestVerification(events);
  const executable = evaluateRequiredExecutableTerms(contract, { commandCwd, events, state });
  const requestedArtifacts = evaluateRequestedArtifactRequirements(contract, {
    commandCwd,
    state,
  });
  const exactCopies = evaluateExactCopies(contract, { commandCwd, readOnlyRoots, events, state });
  if (
    !exactOutputPaths.length &&
    !requiredTextTerms.length &&
    !requiredExecutableTerms.length &&
    !forbiddenTextTerms.length &&
    !requestedArtifacts.checked && !exactCopies.checked
  ) {
    return projectTestVerification.checked
      ? {
          ok: projectTestVerification.ok,
          checked: true,
          projectTestVerification,
          reason: projectTestVerification.reason,
        }
      : { ok: true, checked: Boolean(savedEdit || inputReads.checked), inputReads, projectTestVerification,
          reason: savedEdit ? "The saved edit matches its patch and current readback."
            : inputReads.checked ? "Requested input reads were observed; no output file contract was inferred." : "No semantic file contract was inferred." };
  }
  if (!exactOutputPaths.length) {
    const ok = executable.ok && projectTestVerification.ok && requestedArtifacts.ok && exactCopies.ok;
    return {
      ok,
      checked: executable.checked || projectTestVerification.checked || requestedArtifacts.checked,
      reason: !requestedArtifacts.ok
        ? requestedArtifacts.reason
        : !executable.ok
        ? executable.reason
        : !projectTestVerification.ok
          ? projectTestVerification.reason
          : requestedArtifacts.checked
            ? requestedArtifacts.reason
            : "Semantic text terms were inferred, but no exact output path was inferred for deterministic file inspection.",
      requiredTextTerms,
      requiredExecutableTerms,
      forbiddenTextTerms,
      requestedArtifacts,
      missingExecutableTerms: executable.missingExecutableTerms,
      executableSourcePaths: executable.executableSourcePaths,
      executable,
      projectTestVerification,
    };
  }

  const files = exactOutputPaths.map((rawPath) => {
    const absolutePath = resolveContractPath(commandCwd, rawPath);
    try {
      if ((contract.exactEmptyOutputPaths || []).includes(rawPath)) {
        if (!ownedEmptyOutputFile(commandCwd, absolutePath)) throw new Error("Empty output is not an owned regular file");
      }
      const content = fs.readFileSync(absolutePath, "utf8");
      return { rawPath, absolutePath, exists: true, content };
    } catch {
      return { rawPath, absolutePath, exists: false, content: "" };
    }
  });
  const missingFiles = files.filter((file) => !file.exists).map((file) => file.rawPath);
  const nonemptyFiles = files.filter(file => (contract.exactEmptyOutputPaths || []).includes(file.rawPath) && file.exists && file.content.length !== 0).map(file => file.rawPath);
  const combinedContent = files.map((file) => file.content).join("\n");
  const missingRequiredText = requiredTextTerms.filter((term) => !combinedContent.includes(term));
  const presentForbiddenText = forbiddenTextTerms.filter((term) => combinedContent.includes(term));
  const sourceGrounding = evaluateSourceGrounding(contract, files, { commandCwd, events, state });
  const ok =
    missingFiles.length === 0 &&
    nonemptyFiles.length === 0 &&
    exactCopies.ok &&
    missingRequiredText.length === 0 &&
    presentForbiddenText.length === 0 &&
    executable.ok &&
    sourceGrounding.ok &&
    projectTestVerification.ok &&
    requestedArtifacts.ok;
  return {
    ok,
    checked: true,
    exactOutputPaths,
    requiredTextTerms,
    requiredExecutableTerms,
    forbiddenTextTerms,
    requestedArtifacts,
    missingFiles,
    nonemptyFiles,
    exactCopies,
    missingRequiredText,
    missingExecutableTerms: executable.missingExecutableTerms,
    executableSourcePaths: executable.executableSourcePaths,
    presentForbiddenText,
    executable,
    sourceGrounding,
    projectTestVerification,
    unsupportedCommandClaims: sourceGrounding.unsupportedCommandClaims || [],
    unsupportedPathClaims: sourceGrounding.unsupportedPathClaims || [],
    unsupportedOutputClaims: sourceGrounding.unsupportedOutputClaims || [],
    groundedCommandExamples: sourceGrounding.groundedCommandExamples || [],
    groundedPathExamples: sourceGrounding.groundedPathExamples || [],
    missingSourceReads: sourceGrounding.missingSourceReads || [],
    missingSourceChecks: sourceGrounding.missingSourceChecks || [],
    inspectedFiles: files.map((file) => ({
      path: file.rawPath,
      exists: file.exists,
      chars: file.content.length,
    })),
    reason: ok
      ? "Exact output files satisfy inferred semantic hard constraints."
      : [
          missingFiles.length ? `Missing exact output files: ${missingFiles.join(", ")}` : "",
          nonemptyFiles.length ? `Outputs required to be exactly empty contain bytes: ${nonemptyFiles.join(", ")}` : "",
          !exactCopies.ok ? `Exact copy bytes are not verified: ${exactCopies.issues.map(issue => `${issue.sourcePath || ""} -> ${issue.destinationPath || ""} (${issue.reason})`).join(", ")}. ${exactCopies.issues.some(issue => issue.destinationMayChange) ? "Verify the original copy publication and the ordered native changes to its destination. Do not undo an authorized customization merely to make the final file equal the template; an unproven copy phase must be repaired before reapplying that customization." : "Read the current source and repair only the destination; preserve its BOM, line endings and trailing newline."} Verification is bounded to regular files up to ${MAX_COPY_VERIFICATION_BYTES} bytes in approved roots.` : "",
          missingRequiredText.length ? `Missing required text terms: ${missingRequiredText.join(", ")}` : "",
          !executable.ok ? executable.reason : "",
          presentForbiddenText.length ? `Forbidden text terms present: ${presentForbiddenText.join(", ")}` : "",
          !sourceGrounding.ok ? sourceGrounding.reason : "",
          !projectTestVerification.ok ? projectTestVerification.reason : "",
          !requestedArtifacts.ok ? requestedArtifacts.reason : "",
        ]
          .filter(Boolean)
          .join("; "),
  };
}

function eventToEvidence(event = {}) {
  const type = String(event.type || "");
  const data = event.data && typeof event.data === "object" ? event.data : {};
  const evidence = [];
  if (type === "file.changed") {
    evidence.push({
      category: "file",
      source: type,
      target: data.path || data.file || "",
      proof: "workspace file changed",
      verified: true,
    });
  }
  if (["canvas.item", "canvas.selected", "image.generated"].includes(type)) {
    evidence.push({
      category: "artifact",
      source: type,
      target: data.path || data.artifactId || data.outputPath || "",
      proof: type,
      verified: true,
      virtualArtifact: Boolean(data.artifactId && !data.path && !data.outputPath),
    });
    if (type === "image.generated") {
      evidence.push({
        category: "visual",
        source: type,
        target: data.path || data.outputPath || "",
        proof: "image generation artifact",
        verified: true,
      });
    }
  }
  if (type === "tool.completed") {
    evidence.push(...toolPayloadToEvidence(data, type));
  }
  return evidence;
}

function nativePublishedPath(value) {
  return typeof value === "string" && value.length > 0 && value.length <= 4096 && value.isWellFormed() &&
    !value.includes("\\") && !value.includes("\0") && !path.isAbsolute(value) && path.posix.normalize(value) === value &&
    value !== "." && value !== ".." && !value.startsWith("../") && !isSensitiveWorkspacePath(value);
}

function nativeArtifactChange(change) {
  if (!change || typeof change !== "object" || types.isProxy(change) ||
      ![Object.prototype, null].includes(Object.getPrototypeOf(change))) return null;
  const fields = Object.getOwnPropertyDescriptors(change);
  if (Reflect.ownKeys(fields).some(key => typeof key !== "string" || !fields[key].enumerable || !("value" in fields[key]))) return null;
  const value = key => fields[key]?.value;
  const target = value("path"), digest = value("afterHash"), bytes = value("afterBytes");
  if (value("ok") !== true || !nativePublishedPath(target)) return null;
  if (value("action") === "apply_patch_delete") {
    return value("deleted") === true && digest === null && bytes === 0 && typeof value("beforeHash") === "string" &&
      /^[a-f0-9]{64}$/.test(value("beforeHash")) ? { target, deleted: true } : null;
  }
  if (value("deleted") === true || value("movePending") === true ||
      !["apply_patch_add", "apply_patch_update", "apply_patch_replace", "apply_patch_move"].includes(value("action")) ||
      typeof digest !== "string" || !/^[a-f0-9]{64}$/.test(digest) ||
      !Number.isSafeInteger(bytes) || bytes < 0 || bytes > 220_000) return null;
  let metadata = null;
  const publication = value("publication");
  if (!publication || typeof publication !== "object" || types.isProxy(publication) ||
      ![Object.prototype, null].includes(Object.getPrototypeOf(publication))) return null;
  {
    const pub = Object.getOwnPropertyDescriptors(publication);
    if (Reflect.ownKeys(pub).some(key => !["method", "fileSynced", "sourceMetadata", "stagingCleanupPending", "stagingPath"].includes(key) ||
        !pub[key].enumerable || !("value" in pub[key])) ||
        !["rename", "exclusive-link"].includes(pub.method?.value) || pub.fileSynced?.value !== true) return null;
    const descriptor = pub.sourceMetadata;
    if (descriptor) {
      if (!descriptor.enumerable || !("value" in descriptor)) return null;
      const raw = descriptor.value;
      if (!raw || typeof raw !== "object" || types.isProxy(raw) || ![Object.prototype, null].includes(Object.getPrototypeOf(raw))) return null;
      const data = Object.getOwnPropertyDescriptors(raw), keys = Reflect.ownKeys(data);
      if (keys.length !== 3 || keys.some(key => !["mode", "uid", "gid"].includes(key) || !data[key].enumerable || !("value" in data[key]))) return null;
      const mode = data.mode?.value, uid = data.uid?.value, gid = data.gid?.value;
      if (!Number.isInteger(mode) || mode < 0 || mode > 0o777 ||
          !Number.isSafeInteger(uid) || uid < 0 || uid > 0xffffffff || !Number.isSafeInteger(gid) || gid < 0 || gid > 0xffffffff) return null;
      metadata = { mode, uid, gid };
    }
  }
  if (value("action") === "apply_patch_move" && (!metadata || !nativePublishedPath(value("fromPath")) || value("fromPath") === target)) return null;
  return { target, sha256: digest, bytes, ...(metadata ? { metadata } : {}) };
}

function toolPayloadToEvidence(payload = {}, source = "tool") {
  const authoritativeRoutineObserved = Boolean(
    payload?.authoritativeReadOnlyRoutine === true &&
      payload?.authoritativeRoutineObserved === true
  );
  if (
    !payload ||
    typeof payload !== "object" ||
    payload.blocked ||
    (payload.ok === false && !authoritativeRoutineObserved)
  ) {
    return [];
  }
  const toolName = String(payload.toolName || payload.name || "");
  const args = payload.args && typeof payload.args === "object" ? payload.args : {};
  const text = normalizedText(
    toolName,
    args.command,
    payload.stdout,
    payload.stderr,
    payload.result,
    payload.path,
    payload.reportPath,
    payload.outputPath,
    payload.artifactPath
  );
  const evidence = [];
  const push = (category, proof, target = "", details = {}) => {
    evidence.push({
      category,
      source,
      toolName,
      target: compact(target || payload.path || payload.outputPath || payload.artifactPath || args.path || args.command || payload.url || "", 260),
      proof: compact(proof, 500),
      verified: payload.ok !== false || authoritativeRoutineObserved,
      goalRevision: Math.max(0, Number(payload.goalRevision || 0)),
      mutationRevision: Math.max(0, Number(payload.projectMutationRevision || 0)),
      ...details,
    });
  };

  if (["write_file", "apply_patch"].includes(toolName) || payload.path || payload.reportPath || Array.isArray(payload.changes)) {
    push(
      "file",
      `${toolName || "tool"} produced file/workspace evidence`,
      payload.path || payload.reportPath || args.path || ""
    );
  }
  // A successful multi-file patch has no single top-level path. Its closed
  // per-file native receipts, rather than the now-removed input read or model
  // summary, identify the durable output. Pending copies and deletions are not
  // completed artifact receipts. Revalidate bytes/metadata below on every use.
  const changes = payload.changes;
  if (toolName === "apply_patch" && payload.ok === true && !types.isProxy(changes) &&
      Array.isArray(changes) && Object.getPrototypeOf(changes) === Array.prototype && changes.length <= 64 &&
      Reflect.ownKeys(changes).length === changes.length + 1) {
    const records = [], paths = new Set();
    let valid = true;
    for (let index = 0; index < changes.length; index++) {
      const field = Object.getOwnPropertyDescriptor(changes, String(index));
      if (!field?.enumerable || !("value" in field)) { valid = false; break; }
      const record = nativeArtifactChange(field.value);
      if (!record || paths.has(record.target)) { valid = false; break; }
      paths.add(record.target); records.push(record);
    }
    if (valid) for (const record of records) if (!record.deleted) push("artifact", "native per-file patch publication", record.target,
        { target: record.target, nativeFileChange: { sha256: record.sha256, bytes: record.bytes,
          ...(record.metadata ? { metadata: record.metadata } : {}) } });
  }
  if (
    toolName === "run_command" &&
    payload.explicitHeadRestore === true &&
    Array.isArray(payload.explicitHeadRestorePaths)
  ) {
    for (const restoredPath of payload.explicitHeadRestorePaths
      .map((item) => String(item || "").trim())
      .filter(Boolean)
      .slice(0, 24)) {
      push(
        "file",
        "runtime-verified exact task-owned HEAD restore",
        restoredPath,
        { explicitHeadRestore: true }
      );
    }
  }
  if (toolName === "run_command" || payload.stdout || Number.isInteger(payload.exitCode)) {
    const command = normalizeProjectCommand(args.command || "");
    const exitWrapper = parseNonMutatingExitStatusWrapper(command);
    const explicitExitStatus = exitWrapper
      ? parseExplicitExitStatus(payload.stdout || "")
      : undefined;
    push(
      "command",
      `exit=${payload.exitCode ?? 0} stdout=${compact(payload.stdout || "", 260)}`,
      args.command || "",
      {
        command,
        ...(Number.isSafeInteger(payload.commandSequence) ? { commandSequence: payload.commandSequence } : {}),
        mutationRevision: Math.max(0, Number(payload.projectMutationRevision || 0)),
        ...(payload.requiredCommandBatchId
          ? { requiredCommandBatchId: String(payload.requiredCommandBatchId) }
          : {}),
        ...(payload.requiredProjectCommand
          ? { requiredProjectCommand: normalizeProjectCommand(payload.requiredProjectCommand) }
          : {}),
        ...(authoritativeRoutineObserved
          ? {
              authoritativeReadOnlyRoutine: true,
              authoritativeRoutineId: String(payload.authoritativeRoutineId || ""),
              authoritativeRoutineOutcome: String(payload.authoritativeRoutineOutcome || "status"),
            }
          : {}),
        ...(exitWrapper ? { explicitExitStatus } : {}),
      }
    );
  }
  if (payload.projectTest?.passed === true) {
    push(
      "test",
      `project tests passed for mutation revision ${Number(payload.projectTest.mutationRevision || 0)}`,
      payload.projectTest.command || args.command || "",
      {
        command: normalizeProjectCommand(payload.projectTest.command || args.command || ""),
        mutationRevision: Math.max(0, Number(payload.projectTest.mutationRevision || 0)),
        ...(Number.isSafeInteger(payload.projectTest.commandSequence) ? { commandSequence: payload.projectTest.commandSequence } : {}),
      }
    );
  }
  if (
    toolName === "deep_research" &&
    payload.status === "completed" &&
    payload.reportPath &&
    payload.artifactPath &&
    payload.audit &&
    payload.coverage
  ) {
    push(
      "command",
      [
        "deep_research deterministic audit completed",
        `citationCoverage=${Number(payload.audit.citationCoverage || 0)}`,
        `verifiedClaims=${Number(payload.coverage.verifiedClaimCount || 0)}`,
        `quoteVerificationRate=${Number(payload.coverage.quoteVerificationRate || 0)}`,
      ].join(" "),
      payload.reportPath
    );
  }
  if (["start_long_job", "long_job_status"].includes(toolName)) {
    push(
      "command",
      `${toolName} ${payload.state ? `state=${payload.state}` : payload.background ? "background=true" : ""} status=${payload.statusPath || ""}`,
      payload.statusPath || payload.expectedOutputPath || args.command || ""
    );
    push(
      "artifact",
      `${toolName} produced durable status/log artifact paths`,
      payload.statusMarkdownPath || payload.statusPath || payload.expectedOutputPath || ""
    );
  }
  if (["open_url", "click", "type", "scroll", "press", "back"].includes(toolName) || /\b(browser|chrome|cdp|playwright|selenium|upload|attach|submit|click|tab|page)\b/.test(text)) {
    push("browser", `${toolName || "browser tool"} affected or inspected browser/UI state`, payload.url || args.url || args.command || "");
  }
  const artifactTools = new Set([
    "open_workspace_file",
    "preview_workspace",
    "send_to_canvas",
    "generate_image",
    "read_image",
    "writing_specialist",
    "json_specialist",
    "json_specialist_batch",
  ]);
  const artifactPath = firstArtifactPath(
    payload.artifactPath,
    payload.outputPath,
    payload.reportPath,
    payload.path,
    args.path,
    text
  );
  if (artifactTools.has(toolName) || payload.artifactId || artifactPath) {
    push(
      "artifact",
      `${toolName || "tool"} produced or inspected an artifact`,
      artifactPath || payload.artifactId || "",
      { virtualArtifact: Boolean(payload.artifactId && !artifactPath) }
    );
  }
  if (["read_image", "generate_image"].includes(toolName) || /\b(screenshot|visible|thumbnail|preview|image)\b/.test(text)) {
    push("visual", `${toolName || "tool"} supplied visual evidence`, payload.path || payload.outputPath || args.path || "");
  }
  const gitActions = Array.isArray(payload.verifiedGitActions)
    ? payload.verifiedGitActions
    : inferSuccessfulGitActionsFromCommandResult(payload);
  if (gitActions.length) {
    push(
      "git",
      `git ${gitActions.join("+")} evidence: ${compact(payload.stdout || args.command || "", 260)}`,
      args.command || "",
      {
        gitAction: gitActions.at(-1),
        gitActions,
        goalRevision: Math.max(
          0,
          Number(payload.verifiedGitGoalRevision ?? payload.goalRevision ?? 0)
        ),
        mutationRevision: Math.max(
          0,
          Number(
            payload.verifiedGitMutationRevision ??
              payload.projectMutationRevision ??
              0
          )
        ),
      }
    );
  }
  if (/\b(npm publish|publish|deploy|submit|generate video|uploaded|submitted)\b/.test(text) || /发布|部署|提交|生成视频/.test(text)) {
    push("publish", `publish/submit evidence: ${compact(payload.stdout || payload.result || args.command || "", 260)}`, args.command || "");
  }
  return evidence;
}

const ARTIFACT_EXTENSION_PATTERN = /\.(?:md|json|csv|txt|html?|tex|pdf|docx|pptx|xlsx|png|jpe?g|webp|svg|mp4|mov|mkv|webm|wav|mp3|flac|zip|7z|tar|gz|step|stp|stl|3mf)$/i;
const ARTIFACT_PATH_PATTERN = /(?:^|[\s"'`(=])([^\s"'`()=]+\.(?:md|json|csv|txt|html?|tex|pdf|docx|pptx|xlsx|png|jpe?g|webp|svg|mp4|mov|mkv|webm|wav|mp3|flac|zip|7z|tar|gz|step|stp|stl|3mf))(?:$|[\s"'`),;:])/i;

function firstArtifactPath(...values) {
  for (const value of values) {
    const candidate = String(value || "").trim();
    if (!candidate) continue;
    if (!/\s/.test(candidate) && ARTIFACT_EXTENSION_PATTERN.test(candidate)) {
      return candidate;
    }
    const match = candidate.match(ARTIFACT_PATH_PATTERN);
    if (match?.[1]) return match[1];
  }
  return "";
}

function revalidateArtifactEvidence(item = {}, state = {}, context = {}, contract = {}) {
  if (item?.category !== "artifact" || item?.verified === false || item?.virtualArtifact === true) return item;
  const candidate = item.nativeFileChange ? item.target : firstArtifactPath(item.target, item.proof);
  if (!candidate) {
    return item.toolName === "run_command"
      ? {
          ...item,
          verified: false,
          proof: `${item.proof || "artifact evidence"}; no durable artifact path was reported`,
        }
      : item;
  }
  const commandCwd = String(
    context.commandCwd ||
      state.commandCwd ||
      state.meta?.runtimeConfig?.commandCwd ||
      process.cwd()
  );
  const resolved = path.isAbsolute(candidate) ? candidate : path.resolve(commandCwd, candidate);
  let durable = false;
  try {
    const stat = item.nativeFileChange ? fs.lstatSync(resolved) : fs.statSync(resolved);
    const exactEmpty = (contract.exactEmptyOutputPaths || []).some(raw => resolveContractPath(commandCwd, raw) === resolved);
    if (item.nativeFileChange) {
      if (!stat.isFile() || stat.isSymbolicLink() ||
          fs.realpathSync(resolved) !== path.resolve(fs.realpathSync(commandCwd), candidate)) {
        throw new Error("Native output is no longer a regular file at its published path.");
      }
      const boundary = createWorkspaceReadBoundarySync({ root: commandCwd });
      const current = readWorkspaceFileSnapshotSync(resolved, boundary, { maxBytes: 220_000, text: true });
      const expected = item.nativeFileChange, metadata = expected.metadata;
      durable = stat.isFile() && current.buffer.length === expected.bytes &&
        crypto.createHash("sha256").update(current.buffer).digest("hex") === expected.sha256 &&
        (!metadata || (stat.mode & 0o7777) === metadata.mode && stat.uid === metadata.uid && stat.gid === metadata.gid);
    } else {
      durable = exactEmpty
        ? ownedEmptyOutputFile(commandCwd, resolved)?.size === 0
        : stat.isDirectory() || stat.isFile() && stat.size > 0;
    }
  } catch {
    durable = false;
  }
  return {
    ...item,
    target: candidate,
    resolvedTarget: resolved,
    verified: durable,
    proof: durable
      ? item.proof
      : `${item.proof || "artifact evidence"}; artifact path no longer exists or is empty`,
  };
}

function messageToEvidence(message = {}) {
  if (message.role !== "tool") return [];
  try {
    return toolPayloadToEvidence(JSON.parse(message.content || "{}"), "tool-message");
  } catch {
    return [];
  }
}

export function nativeCommandVerificationDigest(run) {
  if (!run || typeof run !== "object" || types.isProxy(run) ||
      ![Object.prototype, null].includes(Object.getPrototypeOf(run))) return null;
  const fields = Object.getOwnPropertyDescriptors(run), keys = Reflect.ownKeys(fields);
  if (keys.some(key => typeof key !== "string") || keys.length > 64) return null;
  const facts = [];
  for (const key of keys.sort()) {
    if (key === "nativeResultCheckpoint") continue;
    const field = fields[key];
    if (!field.enumerable || !("value" in field)) return null;
    const value = field.value;
    if (typeof value === "string" && value.isWellFormed()) {
      facts.push([key, "string-sha256", crypto.createHash("sha256").update(value).digest("hex")]);
    } else if (value === null || typeof value === "boolean" || Number.isSafeInteger(value)) {
      facts.push([key, typeof value, value]);
    } else return null;
  }
  return crypto.createHash("sha256").update(JSON.stringify(facts)).digest("hex");
}

export function boundedNativeCommandCheckpointResult(result) {
  // Commands already exist in the verification record: bind them by its digest,
  // rather than duplicating arbitrarily long argv in this bounded projection.
  const text = (value, limit) => {
    let current = String(value || "");
    // Cutting a type annotation can change its redaction classification.
    // Persist only a bounded fixed point; omit nonconverging presentation text.
    for (let attempt = 0; attempt < 4; attempt++) {
      const next = Array.from(redactSensitiveText(current)).slice(0, limit).join("");
      if (next === current) return next;
      current = next;
    }
    return "";
  };
  if (!Number.isSafeInteger(result.exitCode) || !Number.isSafeInteger(result.goalRevision) || result.goalRevision < 1 ||
      !Number.isSafeInteger(result.projectMutationRevision) || result.projectMutationRevision < 0 ||
      (result.commandSequence !== undefined && (!Number.isSafeInteger(result.commandSequence) || result.commandSequence < 1 ||
        (result.projectTest && result.projectTest.commandSequence !== result.commandSequence))) ||
      (result.projectTest && (!Number.isSafeInteger(result.projectTest.mutationRevision) || result.projectTest.mutationRevision < 0))) {
    const error = new Error("Native command checkpoint revisions or outcome were invalid.");
    error.code = "NATIVE_COMMAND_CHECKPOINT_INVALID";
    throw error;
  }
  return {
    toolName: "run_command", ok: result.ok === true, exitCode: result.exitCode,
    stdout: text(result.stdout, 1800), stderr: text(result.stderr, 1200),
    goalRevision: result.goalRevision, projectMutationRevision: result.projectMutationRevision,
    ...(Number.isSafeInteger(result.commandSequence) ? { commandSequence: result.commandSequence } : {}),
    ...(readCommandMutationEvidence(result.commandMutationEvidence) ? { commandMutationEvidence: readCommandMutationEvidence(result.commandMutationEvidence) } : {}),
    noMatch: result.noMatch === true, semanticOutcome: result.semanticOutcome === "no-match" ? "no-match" : "",
    noMatchExitIsSuccess: result.commandPolicy?.noMatchExitIsSuccess === true,
    authoritativeReadOnlyRoutine: result.authoritativeReadOnlyRoutine === true,
    authoritativeRoutineObserved: result.authoritativeRoutineObserved === true,
    authoritativeRoutineId: text(result.authoritativeRoutineId, 128),
    authoritativeRoutineOutcome: text(result.authoritativeRoutineOutcome, 32),
    ...(result.diagnosticCommandObserved === true ? {
      diagnosticCommandObserved: true, diagnosticExitCode: result.diagnosticExitCode,
    } : {}),
    projectTest: result.projectTest ? { passed: result.projectTest.passed === true,
      mutationRevision: result.projectTest.mutationRevision,
      ...(Number.isSafeInteger(result.projectTest.commandSequence) ? { commandSequence: result.projectTest.commandSequence } : {}) } : null,
  };
}

function checkpointedCommandEvidence(state, existing, context = {}) {
  const goal = state.meta?.goalContract || {}, task = String(goal.taskGoal || state.goal || "").trim();
  if (!task || !Number.isSafeInteger(goal.revision) || !Number.isSafeInteger(goal.taskBoundaryRevision) ||
      goal.taskBoundaryRevision < 1 || goal.taskBoundaryRevision > goal.revision) return [];
  const digest = value => crypto.createHash("sha256").update(value).digest("hex");
  const taskHash = digest(task), history = Array.isArray(goal.history) ? goal.history : [];
  const runs = state.meta?.projectVerification?.commandRuns;
  if (!Array.isArray(runs)) return [];
  const key = item => JSON.stringify([item.category, item.toolName, item.command,
    item.goalRevision, item.mutationRevision, item.commandSequence ?? null, item.requiredCommandBatchId || "", item.requiredProjectCommand || ""]);
  const known = new Set(existing.map(key)), evidence = [];
  for (const run of runs.slice(-40)) {
    if (!run || typeof run !== "object" || types.isProxy(run)) continue;
    const property = Object.getOwnPropertyDescriptor(run, "nativeResultCheckpoint");
    const checkpoint = property?.enumerable && "value" in property ? property.value : null;
    if (!checkpoint || typeof checkpoint !== "object" || types.isProxy(checkpoint) ||
        ![Object.prototype, null].includes(Object.getPrototypeOf(checkpoint))) continue;
    const fields = Object.getOwnPropertyDescriptors(checkpoint);
    const keys = ["schemaVersion", "toolCallId", "taskHash", "runSha256", "resultSha256", "resultJson"];
    if (Reflect.ownKeys(fields).length !== keys.length || keys.some(name =>
      !fields[name]?.enumerable || !("value" in fields[name]))) continue;
    const get = name => fields[name].value;
    if (get("schemaVersion") !== 2 || get("taskHash") !== taskHash ||
        !get("runSha256") || get("runSha256") !== nativeCommandVerificationDigest(run) ||
        typeof get("toolCallId") !== "string" || !get("toolCallId") ||
        typeof get("resultJson") !== "string" || !get("resultJson").isWellFormed() ||
        Buffer.byteLength(get("resultJson"), "utf8") > 131072 ||
        get("resultSha256") !== digest(get("resultJson"))) continue;
    let payload;
    try { payload = JSON.parse(get("resultJson")); } catch { continue; }
    let canonical;
    try { canonical = JSON.stringify(boundedNativeCommandCheckpointResult({ ...payload,
      commandPolicy: { noMatchExitIsSuccess: payload?.noMatchExitIsSuccess } })); } catch { continue; }
    if (!payload || canonical !== get("resultJson") ||
        payload.toolName !== "run_command" || typeof run.command !== "string" || !run.command.trim() ||
        typeof run.ok !== "boolean" || !Number.isSafeInteger(payload.exitCode) ||
        !Number.isSafeInteger(payload.projectMutationRevision) || payload.projectMutationRevision < 0 ||
        payload.projectMutationRevision !== run.mutationRevision ||
        payload.commandSequence !== run.commandSequence ||
        !Number.isSafeInteger(payload.goalRevision) || payload.goalRevision < goal.taskBoundaryRevision ||
        payload.goalRevision > goal.revision) continue;
    const routineObserved = payload.authoritativeReadOnlyRoutine === true && payload.authoritativeRoutineObserved === true &&
      run.authoritativeReadOnlyRoutine === true && run.authoritativeRoutineObserved === true;
    const active = state.meta?.activeExecutionContract || {};
    const diagnosticObserved = context.readOnlyDiagnostic === true && isCurrentReadOnlyDiagnosticExecution(state) && payload.diagnosticCommandObserved === true &&
      run.diagnosticCommandObserved === true && run.diagnosticGoalRevision === active.revision &&
      payload.goalRevision >= active.revision && payload.goalRevision <= goal.revision && diagnosticMutationBelongsToCurrentExecution(state, run.mutationRevision) &&
      run.privateMutationRevision === 0 && Number.isSafeInteger(payload.diagnosticExitCode) &&
      payload.diagnosticExitCode > 0 && payload.diagnosticExitCode <= 255 &&
      ![126, 127].includes(payload.diagnosticExitCode) &&
      payload.diagnosticExitCode === run.diagnosticExitCode &&
      payload.diagnosticExitCode === (Object.hasOwn(run, 'explicitExitStatus') ? run.explicitExitStatus : payload.exitCode);
    const noMatch = payload.noMatch === true && payload.semanticOutcome === "no-match" &&
      payload.noMatchExitIsSuccess === true && payload.exitCode === 1 && !payload.stdout && !payload.stderr;
    if ((!payload.ok && !routineObserved && !diagnosticObserved) || (payload.exitCode !== 0 && !noMatch && !routineObserved && !diagnosticObserved) ||
        (payload.projectTest?.passed === true && run.ok !== true)) continue;
    if (payload.projectTest?.passed === true &&
        (payload.projectTest.mutationRevision !== run.mutationRevision ||
        !(Array.isArray(state.meta?.projectVerification?.testRuns) ? state.meta.projectVerification.testRuns : []).some(test =>
          test?.passed === true && test.ok === true && test.command === run.command && test.at === run.at &&
          test.mutationRevision === run.mutationRevision && test.privateMutationRevision === run.privateMutationRevision &&
          test.commandSequence === payload.projectTest.commandSequence))) continue;
    let continuous = true;
    for (let revision = payload.goalRevision + 1; revision <= goal.revision; revision++) {
      const entries = history.filter(entry => entry?.revision === revision);
      if (entries.length !== 1 || entries[0].taskHash !== taskHash ||
          !(entries[0].relation === "same-task" || entries[0].kind === "same-task-continuation")) {
        continuous = false; break;
      }
    }
    if (!continuous) continue;
    // Supplement only command/test observations. Ordered Git and publish proof
    // must never be rebuilt from mirrored or compacted model history.
    const observation = { ...payload, args: { command: run.command },
      ...(run.requiredCommandBatchId ? { requiredCommandBatchId: run.requiredCommandBatchId } : {}),
      ...(run.requiredProjectCommand ? { requiredProjectCommand: run.requiredProjectCommand } : {}),
      ...(payload.projectTest ? { projectTest: { ...payload.projectTest, command: run.command } } : {}),
    };
    if (diagnosticObserved) {
      for (const category of ['command', 'test']) {
        const item = {
        category, source: 'native-diagnostic-checkpoint', toolName: 'run_command', command: normalizeProjectCommand(run.command),
        target: compact(run.command, 260), proof: 'Observed diagnostic failure; not a passing test or repair.',
        verified: true, diagnosticOnly: true, passed: false, goalRevision: payload.goalRevision,
        mutationRevision: run.mutationRevision, requiredCommandBatchId: String(run.requiredCommandBatchId || ''),
        requiredProjectCommand: normalizeProjectCommand(run.requiredProjectCommand || ''),
        };
        if (!known.has(key(item))) { known.add(key(item)); evidence.push(item); }
      }
    }
    for (const item of toolPayloadToEvidence(observation, "native-command-checkpoint")) {
      if (!["command", "test"].includes(item.category) || known.has(key(item))) continue;
      if (item.category === "command" && Object.prototype.hasOwnProperty.call(item, "explicitExitStatus")) {
        // The bounded stdout is presentation, not authority for the final
        // status marker. Use the digest-bound native outcome, including failure.
        const status = Object.getOwnPropertyDescriptor(run, "explicitExitStatus")?.value;
        item.explicitExitStatus = Number.isSafeInteger(status) ? status : null;
      }
      known.add(key(item)); evidence.push(item);
    }
  }
  return evidence;
}

export function buildScsEvidenceLedger({ state = {}, context = {}, contract = {} } = {}) {
  // Every final/progress gate consumes the same diagnostic evidence. A caller
  // may explicitly disable it, but need not repeat the runtime's authority flag
  // when the contract and exact current execution already prove that scope.
  if (!Object.hasOwn(context, "readOnlyDiagnostic") && contract.readOnlyDiagnostic === true &&
      isCurrentReadOnlyDiagnosticExecution(state)) {
    context = { ...context, readOnlyDiagnostic: true };
  }
  const events = reconcileTmuxGitEvidenceEvents(
    Array.isArray(context.events) ? context.events : []
  );
  const messages = Array.isArray(state.messages) ? state.messages : [];
  const eventEvidence = events.flatMap(eventToEvidence);
  // A diagnostic failure proves an observation, never a passing test or repair.
  // Only the runtime may opt in after checking the current read-only execution
  // and its exact authorized command history. Keep each outcome diagnostic-only.
  if (context.readOnlyDiagnostic === true) {
    for (const event of events) {
      const data = event?.data || {};
      const active = state.meta?.activeExecutionContract || {};
      if (event.type !== "tool.completed" || data.toolName !== "run_command" || data.blocked ||
          data.projectTest?.passed !== false || data.projectTest.invalidInvocation === true || !Number.isInteger(data.exitCode) ||
          data.goalRevision < active.revision || data.goalRevision > state.meta?.goalContract?.revision ||
          !(data.diagnosticCommandObserved === true
            ? diagnosticMutationBelongsToCurrentExecution(state, data.projectMutationRevision)
            : data.projectMutationRevision === active.startedMutationRevision) ||
          !(Date.parse(String(event.timestamp || "")) >= Date.parse(String(active.refreshedAt || ""))) ||
          typeof data.args?.command !== "string") continue;
      for (const category of ["command", "test"]) eventEvidence.push({
        category, source: "runtime-diagnostic-observation", toolName: "run_command", target: compact(data.args.command, 260),
        command: normalizeProjectCommand(data.args.command), proof: "Observed failed diagnostic test; not a passing test or completed repair.",
        verified: true, diagnosticOnly: true, passed: false,
        ...(data.diagnosticCommandObserved === true ? {
          requiredCommandBatchId: String(data.requiredCommandBatchId || ''),
          requiredProjectCommand: normalizeProjectCommand(data.requiredProjectCommand || ''),
        } : {}),
        goalRevision: Math.max(0, Number(data.goalRevision || 0)), mutationRevision: Math.max(0, Number(data.projectMutationRevision || 0)),
      });
    }
  }
  // Completed tools are mirrored into both the append-only event stream and
  // model messages. Use the chronological event stream when it is available;
  // otherwise use messages as the durable fallback. Combining both can repeat
  // action sequences and fabricate ordered Git completion.
  const hasCompletedToolEvents = events.some((event) => String(event?.type || "") === "tool.completed");
  const messageEvidence = hasCompletedToolEvents ? [] : messages.flatMap(messageToEvidence);
  const checkpointEvidence = checkpointedCommandEvidence(state, [...eventEvidence, ...messageEvidence], context);
  const items = [...eventEvidence, ...messageEvidence, ...checkpointEvidence]
    .slice(-80)
    .map((item) => revalidateArtifactEvidence(item, state, context, contract))
    .map(item => item.category === "test" && !item.diagnosticOnly && !testCommandSequenceIsCurrent(item, state.meta?.projectVerification || {})
      ? { ...item, verified: false, freshnessReason: "later-potential-command-mutation" } : item);
  const verifiedItems = items.filter((item) => item?.verified !== false);
  const durableGitEvidence = (
    Array.isArray(state.meta?.durableGitEvidence) ? state.meta.durableGitEvidence : []
  )
    .map((item) => ({
      action: String(item?.action || "").toLowerCase(),
      goalRevision: Math.max(0, Number(item?.goalRevision || 0)),
      mutationRevision: Math.max(0, Number(item?.mutationRevision || 0)),
    }))
    .filter((item) => item.action)
    .slice(-80);
  const categories = unique([
    ...verifiedItems.map((item) => item.category),
    ...(durableGitEvidence.length ? ["git"] : []),
  ]);
  const toolNames = unique(verifiedItems.map((item) => item.toolName).filter(Boolean));
  const blockerEvents = events
    .filter((event) => ["tool.blocked", "tool.failed"].includes(String(event?.type || "")))
    .map((event) => event?.data || {});
  const blockerMessages = messages
    .filter((message) => message?.role === "tool")
    .map((message) => {
      try {
        return JSON.parse(message.content || "{}");
      } catch {
        return {};
      }
    });
  // A newer recoverable classification for the same tool/reason supersedes
  // an older generic denial. Prefer the append-only event stream when it is
  // available so mirrored tool messages cannot resurrect stale blockers.
  const blockers = currentBlockersFromEntries(
    blockerEvents.length ? blockerEvents : blockerMessages,
    blockerEvents.length ? "tool-event" : "tool-message"
  )
    .slice(-20)
    .map((item, index) => ({
      id: `b${String(index + 1).padStart(3, "0")}`,
      ...item,
    }));
  return {
    version: 1,
    itemCount: items.length,
    categories,
    toolNames,
    blockerCount: blockers.length,
    blockers,
    durableGitEvidence,
    items: items.map((item, index) => ({
      id: `e${String(index + 1).padStart(3, "0")}`,
      ...item,
    })),
  };
}

export function evaluateScsEvidence(contract = {}, ledger = {}) {
  const required = Array.isArray(contract.requiredEvidence) ? contract.requiredEvidence : [];
  const allowDiagnostics = contract.readOnlyDiagnostic === true && contract.requiresWorkspaceMutation !== true && contract.requiresFileMutation !== true;
  const originalItems = Array.isArray(ledger.items) ? ledger.items : [];
  const ledgerItems = originalItems.filter((item) => item.diagnosticOnly !== true || allowDiagnostics);
  const categoryAllowed = (category) => allowDiagnostics || !originalItems.some((item) => item.diagnosticOnly === true && item.category === category) ||
    ledgerItems.some((item) => item.category === category && item.verified !== false);
  const ledgerCategories = new Set((Array.isArray(ledger.categories) ? ledger.categories : []).filter(categoryAllowed));
  const requiredToolCalls = Array.isArray(contract.requiredToolCalls) ? contract.requiredToolCalls : [];
  const ledgerToolNames = new Set((Array.isArray(ledger.toolNames) ? ledger.toolNames : []).filter((name) =>
    allowDiagnostics || !originalItems.some((item) => item.diagnosticOnly === true && item.toolName === name) ||
    ledgerItems.some((item) => item.toolName === name && item.verified !== false)
  ));
  const requiredGitRevision = Math.max(0, Number(contract.requiredGitRevision || 0));
  const requiredGitMutationRevision = Math.max(
    0,
    Number(contract.requiredGitMutationRevision || 0)
  );
  const durableGitEvidence = (
    Array.isArray(ledger.durableGitEvidence) ? ledger.durableGitEvidence : []
  ).filter(
    (item) =>
      item?.action &&
      (requiredGitRevision === 0 || Number(item?.goalRevision || 0) >= requiredGitRevision) &&
      (requiredGitMutationRevision === 0 ||
        Number(item?.mutationRevision || 0) >= requiredGitMutationRevision)
  );
  const observedGitEvidence = durableGitEvidence.length
    ? durableGitEvidence.map((item) => ({
        category: "git",
        verified: true,
        gitAction: item.action,
        goalRevision: item.goalRevision,
        mutationRevision: item.mutationRevision,
      }))
    : ledgerItems;
  const observedGitActionSequence =
    observedGitEvidence
      .filter(
        (item) =>
          item?.category === "git" &&
          item?.verified !== false &&
          (requiredGitRevision === 0 || Number(item?.goalRevision || 0) >= requiredGitRevision) &&
          (requiredGitMutationRevision === 0 ||
            Number(item?.mutationRevision || 0) >= requiredGitMutationRevision)
      )
      .flatMap((item) =>
        Array.isArray(item.gitActions)
          ? item.gitActions
          : item.gitAction
            ? [item.gitAction]
            : inferGitActionsFromCommand(item.command || item.target || "")
      )
      .map((item) => String(item || "").toLowerCase())
      .filter(Boolean);
  const observedGitActions = unique(observedGitActionSequence);
  const requiredGitActions = Array.isArray(contract.requiredGitActions)
    ? contract.requiredGitActions
    : [];
  const missingGitActions = missingRequiredGitActionSequence(
    requiredGitActions,
    observedGitActionSequence
  );
  const satisfied = [];
  const missing = [];
  for (const requirement of required) {
    const minimumGoalRevision = Math.max(0, Number(requirement.minimumGoalRevision || 0));
    const minimumMutationRevision = Math.max(0, Number(requirement.minimumMutationRevision || 0));
    const matchingEvidence = (item) =>
      item?.category === requirement.category &&
      item?.verified !== false &&
      (minimumGoalRevision === 0 || Number(item?.goalRevision || 0) >= minimumGoalRevision) &&
      (minimumMutationRevision === 0 || Number(item?.mutationRevision || 0) >= minimumMutationRevision);
    const categorySatisfied = requirement.category === "git"
      ? gitActionsSatisfyContract(contract, observedGitActionSequence)
      : minimumGoalRevision > 0 || minimumMutationRevision > 0
        ? ledgerItems.some(matchingEvidence)
        : ledgerCategories.has(requirement.category);
    if (categorySatisfied) {
      satisfied.push(requirement);
    } else {
      missing.push(requirement);
    }
  }
  const missingToolCalls = requiredToolCalls.filter((toolName) => !ledgerToolNames.has(toolName));
  const requiredProjectCommands = unique(
    (Array.isArray(contract.requiredProjectCommands) ? contract.requiredProjectCommands : [])
      .map(normalizeProjectCommand)
      .filter(Boolean)
  );
  const projectMutationRevision = Math.max(0, Number(contract.projectMutationRevision || 0));
  const requiredProjectCommandBatchId = String(
    contract.requiredProjectCommandBatchId || ""
  );
  const requiredProjectCommandBatchCommands = unique(
    (Array.isArray(contract.requiredProjectCommandBatchCommands)
      ? contract.requiredProjectCommandBatchCommands
      : [])
      .map(normalizeProjectCommand)
      .filter(Boolean)
  );
  const requiredProjectCommandRuns = Array.isArray(contract.requiredProjectCommandRuns)
    ? contract.requiredProjectCommandRuns
        .map((run) => ({
          command: normalizeProjectCommand(run?.command || ""),
          mutationRevision: Math.max(0, Number(run?.mutationRevision || 0)),
        }))
        .filter((run) => run.command)
    : [];
  const successfulProjectCommandItems = ledgerItems.filter(
    (item) => item?.category === "command" && item?.verified !== false
  );
  const missingProjectCommands = requiredProjectCommands.filter(
    (requiredCommand) => {
      const batchGoverned =
        requiredProjectCommandBatchId &&
        requiredProjectCommandBatchCommands.includes(requiredCommand);
      const expectedRun = batchGoverned
        ? requiredProjectCommandRuns.find((run) => run.command === requiredCommand)
        : null;
      if (batchGoverned && !expectedRun) return true;
      return !successfulProjectCommandItems.some((item) => {
        if (!observedProjectCommandSatisfies(requiredCommand, item)) return false;
        if (expectedRun) {
          return (
            String(item?.requiredCommandBatchId || "") === requiredProjectCommandBatchId &&
            Number(item?.mutationRevision || 0) === expectedRun.mutationRevision
          );
        }
        return Number(item?.mutationRevision || 0) >= projectMutationRevision;
      });
    }
  );
  const hasAnyEvidence = Number(ledger.itemCount || 0) > 0;
  const missingNonGitEvidence = missing
    .filter((item) => item?.category !== "git")
    .sort((left, right) => {
      const order = new Map([
        ["file", 0],
        ["test", 1],
        ["command", 2],
        ["artifact", 3],
        ["visual", 4],
        ["browser", 5],
        ["publish", 6],
      ]);
      return (order.get(left?.category) ?? 99) - (order.get(right?.category) ?? 99);
    });
  const freshMissingEvidence = missingNonGitEvidence.filter(
    (item) =>
      Number(item?.minimumGoalRevision || 0) > 0 ||
      Number(item?.minimumMutationRevision || 0) > 0
  );
  const minimumMissingMutationRevision = Math.max(
    0,
    ...freshMissingEvidence.map((item) => Number(item?.minimumMutationRevision || 0))
  );
  const evidenceOk = !contract.requiresExternalEvidence || (missing.length === 0 && hasAnyEvidence);
  const ok =
    evidenceOk &&
    missingGitActions.length === 0 &&
    missingToolCalls.length === 0 &&
    missingProjectCommands.length === 0;
  return {
    ok,
    requiresExternalEvidence: Boolean(contract.requiresExternalEvidence),
    hasAnyEvidence,
    satisfied,
    missing,
    requiredToolCalls,
    missingToolCalls,
    requiredGitActions,
    requiredGitRevision,
    observedGitActions,
    missingGitActions,
    requiredProjectCommands,
    requiredProjectCommandBatchId,
    requiredProjectCommandBatchCommands,
    requiredProjectCommandRuns,
    missingProjectCommands,
    reason: ok
      ? "Evidence satisfies the deterministic task contract."
      : missingProjectCommands.length
        ? `Missing successful required project command(s) after the latest change: ${missingProjectCommands.join(", ")}.`
        : missingNonGitEvidence.length
          ? freshMissingEvidence.length
            ? `Missing fresh post-correction evidence${minimumMissingMutationRevision > 0 ? ` after project mutation revision ${minimumMissingMutationRevision}` : ""}: ${missingNonGitEvidence.map((item) => item.category).join(", ")}. Apply the requested source/file correction before validation or Git completion.`
            : `Missing evidence categories: ${missingNonGitEvidence.map((item) => item.category).join(", ")}. Perform the requested work before Git completion.`
        : missingGitActions.length
          ? `Missing required git action(s): ${missingGitActions.join(", ")}.`
        : missingToolCalls.length
        ? `Missing required tool calls: ${missingToolCalls.join(", ")}.`
        : missing.length
        ? `Missing evidence categories: ${missing.map((item) => item.category).join(", ")}.`
        : "Task requires external evidence but the ledger is empty.",
  };
}

export function summarizeScsContractEvidence({ contract = {}, ledger = {}, evaluation = {} } = {}) {
  return {
    contract: {
      outcome: contract.outcome || "",
      taskProfile: contract.taskProfile || "",
      requiresExternalEvidence: Boolean(contract.requiresExternalEvidence),
      requiredEvidence: (contract.requiredEvidence || []).map((item) => ({
        id: item.id,
        category: item.category,
        description: item.description,
        minimumGoalRevision: Number(item.minimumGoalRevision || 0),
        minimumMutationRevision: Number(item.minimumMutationRevision || 0),
      })),
      forbiddenActions: contract.forbiddenActions || [],
      exactOutputPaths: contract.exactOutputPaths || [],
      exactEmptyOutputPaths: contract.exactEmptyOutputPaths || [],
      exactCopyRequirements: contract.exactCopyRequirements || [],
      requiredArtifactKinds: contract.requiredArtifactKinds || [],
      artifactRepairRequirements: contract.artifactRepairRequirements || [],
      artifactQualityIssues: contract.artifactQualityIssues || [],
      exactInputPaths: contract.exactInputPaths || [],
      explicitInputReadPaths: contract.explicitInputReadPaths || [],
      requiredToolCalls: contract.requiredToolCalls || [],
      requiredGitActions: contract.requiredGitActions || [],
      requiredGitRevision: Number(contract.requiredGitRevision || 0),
      requiredGitMutationRevision: Number(contract.requiredGitMutationRevision || 0),
      requiresWorkspaceMutation: Boolean(contract.requiresWorkspaceMutation),
      requiresFileMutation: Boolean(contract.requiresFileMutation),
      requiredProjectCommands: contract.requiredProjectCommands || [],
      requiredProjectCommandBatchId: contract.requiredProjectCommandBatchId || "",
      requiredProjectCommandRuns: contract.requiredProjectCommandRuns || [],
      projectMutationRevision: Number(contract.projectMutationRevision || 0),
      projectTestFiles: contract.projectTestFiles || [],
      requiresSourceGrounding: Boolean(contract.requiresSourceGrounding),
      requiredTextTerms: contract.requiredTextTerms || [],
      requiredExecutableTerms: contract.requiredExecutableTerms || [],
      forbiddenTextTerms: contract.forbiddenTextTerms || [],
      successCriteria: contract.successCriteria || [],
    },
    evidenceLedger: {
      itemCount: ledger.itemCount || 0,
      categories: ledger.categories || [],
      toolNames: ledger.toolNames || [],
      recentItems: (ledger.items || []).slice(-12).map((item) => ({
        id: item.id,
        category: item.category,
        source: item.source,
        toolName: item.toolName || "",
        target: item.target || "",
        proof: compact(item.proof || "", 300),
        gitActions: item.gitActions || (item.gitAction ? [item.gitAction] : []),
        requiredCommandBatchId: item.requiredCommandBatchId || "",
        requiredProjectCommand: item.requiredProjectCommand || "",
      })),
      blockers: (ledger.blockers || []).slice(-8).map((item) => ({
        id: item.id,
        source: item.source,
        toolName: item.toolName || "",
        category: item.category || "",
        target: item.target || "",
        reason: compact(item.reason || "", 300),
        needsApproval: Boolean(item.needsApproval),
      })),
    },
    evaluation: {
      ok: Boolean(evaluation.ok),
      reason: evaluation.reason || "",
      missing: (evaluation.missing || []).map((item) => item.category),
      missingToolCalls: evaluation.missingToolCalls || [],
      missingGitActions: evaluation.missingGitActions || [],
      observedGitActions: evaluation.observedGitActions || [],
      missingProjectCommands: evaluation.missingProjectCommands || [],
      requiredProjectCommandBatchId: evaluation.requiredProjectCommandBatchId || "",
      satisfied: (evaluation.satisfied || []).map((item) => item.category),
    },
  };
}

export function finishResultClaimsBlocker(result = "") {
  const text = String(result || "")
    .replace(
      /\b(?:no|not|without)\s+(?:external\s+)?(?:service|login|credential|approval|permission|api key|blocker)s?\s+(?:is|are\s+)?required\b/gi,
      ""
    )
    .replace(/\b(?:does not|doesn't|do not|don't)\s+require\b[^.\n;]*/gi, "")
    .replace(/(?:没有|沒有|无|無|不存在|无需|無需|不需要)(?:任何)?(?:阻塞|障碍|障礙|登录|登入|认证|認證|授权|授權|批准|审批|審批|权限|權限)/gu, "")
    .replace(/(?:ブロッカー|障害|ログイン|認証|承認|権限)(?:は|が)?(?:ありません|ない|不要です)/gu, "");
  const explicitTaskBlocker =
    /\b(?:the\s+)?(?:task|request|operation|execution|run|workflow|work)\s+(?:is|remains|was)\s+(?:currently\s+)?(?:blocked|denied|forbidden)\b/i.test(
      text
    );
  const firstPersonInability =
    /\b(?:i|we)\s+(?:(?:am|are)\s+)?(?:currently\s+)?(?:unable\s+to|cannot|can't)\s+(?:continue|complete|finish|proceed|execute|run|access|submit|publish|upload|download|authenticate|log\s*in)\b/i.test(
      text
    );
  const sentenceInitialInability =
    /(?:^|[.!?\n]\s*)unable\s+to\s+(?:continue|complete|finish|proceed|execute|run|access|submit|publish|upload|download|authenticate|log\s*in)\b/i.test(
      text
    );
  const explicitExternalCondition =
    /\b(?:quota exhausted|usage limit|rate limit|missing (?:credential|api key)|external blocker)\b|\b(?:access|permission)\s+(?:is\s+)?(?:denied|forbidden)\b|\b(?:login|authentication|credentials?)\s+(?:is|are)\s+required\b|\b(?:requires?|needs?|waiting for|blocked by|encountered)\s+(?:a\s+)?(?:human\s+)?(?:approval|permission|login|credentials?|an? api key|captcha)\b/i.test(
      text
    );
  const nonEnglishBlocker =
    /(?:任务|任務|请求|請求|操作|执行|執行|流程|工作)(?:目前|当前|當前|现在|現在)?(?:被)?(?:阻塞|卡住|受阻|禁止)|(?:我|我们|我們)?(?:目前|当前|當前|现在|現在)?(?:无法|無法|不能|没法|沒法)(?:继续|繼續|完成|执行|執行|访问|訪問|提交|发布|發佈|上传|上傳|下载|下載|登录|登入|认证|認證)|(?:额度|額度|余额|餘額|配额|配額)(?:不足|已用完|耗尽|耗盡)|(?:需要|等待)(?:人工)?(?:登录|登入|认证|認證|授权|授權|批准|审批|審批|权限|權限|验证码|驗證碼)/u.test(text) ||
    /(?:タスク|依頼|操作|実行|ワークフロー|作業)(?:は|が)?(?:ブロック|停止|拒否|禁止)(?:されています|中です)?|(?:続行|完了|実行|アクセス|送信|公開|アップロード|ダウンロード|ログイン|認証)(?:が)?(?:できません|不可能です)|(?:ログイン|認証|承認|権限|認証コード)(?:が)?必要(?:です)?|(?:クォータ|残高|利用枠)(?:が)?(?:不足|枯渇|上限)/u.test(text);
  return (
    explicitTaskBlocker ||
    firstPersonInability ||
    sentenceInitialInability ||
    explicitExternalCondition ||
    nonEnglishBlocker
  );
}

export function finishResultClaimsIncompleteWork(result = "") {
  const text = String(result || "")
    .replace(
      /\b(?:earlier|previous|prior|former)\s+(?:step|attempt|run|verification|check|phase|command|process|audit)\s+(?:was|were|had\s+been)\s+(?:paused|pending|incomplete|unfinished)\b/gi,
      ""
    )
    .replace(
      /\b(?:(?:was|were|had\s+been)\s+)?(?:previously|formerly|earlier|already)[\s-]+(?:paused|pending|incomplete|unfinished)(?:[\s-]+(?:step|attempt|run|verification|check|phase|command|process|audit))?\b/gi,
      ""
    )
    .replace(/\b(?:not|never)\s+(?:paused|pending|incomplete|unfinished)\b/gi, "")
    .replace(
      /\b(?:no|without)\s+(?:remaining|pending|unfinished)\s+(?:work|steps?|tasks?|actions?|changes?)\b/gi,
      ""
    )
    .replace(/\bno\s+(?:further|additional)\s+(?:work|steps?|tasks?|actions?|changes?)\s+(?:is|are\s+)?(?:needed|required)\b/gi, "")
    .replace(/\bno\s+need\s+for\s+(?:further|additional)\s+(?:work|steps?|tasks?|actions?|changes?)\b/gi, "");
  const explicitIncompleteState =
    /\b(?:paused|unfinished|incomplete|not\s+(?:yet\s+)?(?:complete|completed|done)|still\s+(?:needs?|requires?)\s+(?:work|implementation|repair|validation|testing|verification))\b/i.test(
      text
    ) ||
    /\b(?:the\s+)?(?:task|request|agent\s+work|work|implementation|repair|validation|verification|testing|test\s+run|commit|patch|edit|artifact|report|deliverable|submission|upload|download)\s+(?:is|are|remains?|stays?|was|were)?\s*(?:currently\s+)?pending\b/i.test(
      text
    ) ||
    /\bpending\s+(?:agent\s+)?(?:work|steps?|tasks?|actions?|changes?|implementation|repair|validation|verification|testing|tests?|commits?|patches?|edits?|artifacts?|reports?|deliverables?|submissions?|uploads?|downloads?)\b/i.test(
      text
    );
  const promisedFutureAction =
    /\b(?:will|would|going\s+to|still\s+need(?:s)?\s+to)\s+(?:now\s+)?(?:be\s+)?(?:write|written|rewrite|rewritten|replace|replaced|refactor|refactored|patch|patched|create|created|implement|implemented|fix|fixed|repair|repaired|generate|generated|run|test|tested|validate|validated|verify|verified|continue|continued|finish|finished|complete|completed|submit|submitted|publish|published|upload|uploaded|download|downloaded)\b/i.test(
      text
    );
  const asksForApprovalInsteadOfFinishing =
    /\b(?:do you approve|please approve|reply ["']?yes|ask(?:ing)? for approval|need(?:s)? (?:your |user )?approval|must ask(?: the user)?|await(?:ing)? approval)\b/i.test(
      text
    );
  return explicitIncompleteState || promisedFutureAction || asksForApprovalInsteadOfFinishing;
}

export function hasScsBlockerEvidence(ledger = {}) {
  return Number(ledger.blockerCount || 0) > 0 || (Array.isArray(ledger.blockers) && ledger.blockers.length > 0);
}

export function deterministicFinishBlocker(contract = {}, ledger = {}, evaluation = {}) {
  if (!contract.requiresExternalEvidence || evaluation.ok) return null;
  return {
    decision: "finish_rejected",
    confidence: 0.9,
    reason: evaluation.reason || "Required evidence is missing.",
    evidence: [
      `Required: ${(contract.requiredEvidence || []).map((item) => item.category).join(", ") || "external evidence"}`,
      `Present: ${(ledger.categories || []).join(", ") || "none"}`,
      ...(evaluation.missingToolCalls?.length ? [`Required tool calls missing: ${evaluation.missingToolCalls.join(", ")}`] : []),
      ...(evaluation.missingProjectCommands?.length
        ? [`Required project commands missing after the latest change: ${evaluation.missingProjectCommands.join(", ")}`]
        : []),
    ],
    nextRequiredAction:
      "Collect the missing concrete evidence, verify the requested state or artifact, then ask SCS to finish again; if impossible, report a real blocker with proof.",
  };
}
