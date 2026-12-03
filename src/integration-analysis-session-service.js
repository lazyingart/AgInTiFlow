import crypto from "node:crypto";
import { constants as fsConstants } from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";
import { TextDecoder } from "node:util";

import { sanitizeIntegrationArtifact } from "./integration-artifacts.js";
import { publicInferenceJson } from "./integration-inference-json.js";
import {
  classifyIntegrationDocumentArtifactIntent,
  evaluateIntegrationDocumentArtifactCompletion,
  isIntegrationDocumentArtifactRevision,
  isIntegrationPriorArtifactDocumentConversion,
} from "./integration-document-artifacts.js";
import {
  INTEGRATION_DOCUMENT_COMPILE_REQUIREMENTS_SCHEMA_VERSION,
  INTEGRATION_DOCUMENT_WORKER_COMPILE_INTENT_CANDIDATE_SCHEMA_VERSION,
  INTEGRATION_DOCUMENT_WORKER_COMPILE_ISSUE_INTENT_SCHEMA_VERSION,
  INTEGRATION_DOCUMENT_WORKER_COMPILE_ISSUE_REFRESH_SCHEMA_VERSION,
  INTEGRATION_DOCUMENT_WORKER_LIMITS,
  INTEGRATION_DOCUMENT_WORKER_TOOL_NAME,
  IntegrationDocumentWorkerError,
  assertIntegrationDocumentWorkerClient,
  compareIntegrationDocumentWorkerCodeUnits,
  inspectIntegrationDocumentWorkerCommittedFileArtifact,
  inspectIntegrationDocumentWorkerFileArtifact,
  integrationDocumentWorkerDeletionManifestDigest,
  validateIntegrationDocumentWorkerRef,
} from "./integration-document-worker-client.js";
import { inspectIntegrationDocumentCompileRequirements } from "./integration-document-worker-requirements.js";
import {
  createDocumentWorkerCompileIssuanceId,
  digestDocumentWorkerCompileContent,
  digestDocumentWorkerCompileOperation,
  validateDocumentWorkerCompileRequest,
} from "./integration-document-worker-contract.js";
import {
  INTEGRATION_DEEP_RESEARCH_TOOL_NAME,
  INTEGRATION_GROUNDED_SEARCH_TOOL_NAME,
  createIntegrationGroundedSearchArtifactAuthority,
  deriveIntegrationGroundedSearchDomainConstraint,
  inferIntegrationDeepResearchRequestFromPrompt,
  inferIntegrationGroundedSearchRequestFromPrompt,
  integrationGroundedSearchBoundArtifactId,
  planIntegrationGroundedSearchQuery,
  validateIntegrationGroundedSearchArtifactAuthority,
  validateIntegrationSearchQueryFragments,
} from "./integration-grounded-search.js";
import {
  INTEGRATION_FILE_WORKER_INTENT_CANDIDATE_SCHEMA_VERSION,
  INTEGRATION_FILE_WORKER_ISSUE_INTENT_SCHEMA_VERSION,
  INTEGRATION_FILE_WORKER_TOOL_NAME,
  IntegrationFileWorkerError,
  assertIntegrationFileWorkerClient,
  inspectIntegrationFileWorkerArtifact,
  inspectIntegrationFileWorkerCommit,
} from "./integration-file-worker-client.js";
import {
  FILE_WORKER_LIMITS,
  FILE_WORKER_PATTERNS,
  FILE_WORKER_SCHEMA_VERSIONS,
  createFileWorkerIssuanceId,
  digestFileWorkerContent,
  digestFileWorkerPublishOperation,
  fileWorkerDeletionManifestDigest,
  fileWorkerManifestDigest,
  fileWorkerScopeDigests,
  publicFileWorkerPublishRequest,
  validateFileWorkerPublishRequest,
} from "./integration-file-worker-contract.js";
import {
  ACQUIRED_PAPER_MAXIMUM_BYTES,
  acquiredPaperArtifactsDigest,
  validateAcquiredPaperReceipt,
} from "./integration-acquired-paper-contract.js";
import {
  PAPER_ACQUISITION_SCHEMA,
  validatePaperSelectionRequest,
  paperSelectionFromArtifact,
  createPaperAcquisitionIntent,
  validatePaperAcquisitionIntent,
  advancePaperAcquisitionIntent,
  paperReceiptMatchesIntent,
} from "./integration-paper-acquisition-contract.js";
import { INTEGRATION_PAPER_ACQUISITION_TOOL_NAME } from "./integration-paper-acquisition.js";
import { PAPER_CHECKPOINT_SCHEMA, PAPER_RECOVERY_ATTEMPTS, validatePaperCheckpointCandidate, validatePaperCheckpoint } from "./integration-paper-checkpoint.js";
import {
  INTEGRATION_ANALYSIS_MAX_PRIOR_ARTIFACT_JSON_BYTES,
  INTEGRATION_ANALYSIS_MAX_PRIOR_ARTIFACTS,
  INTEGRATION_ANALYSIS_MAX_PRIOR_CONTEXT_BYTES,
  INTEGRATION_ANALYSIS_MAX_TOOL_CALLS,
  INTEGRATION_ANALYSIS_PLANNER_ACTIVATION_SCHEMA_VERSION,
  INTEGRATION_ANALYSIS_PLANNER_SCHEMA_VERSION,
  INTEGRATION_DOCUMENT_REVISION_CONTEXT_BUDGET_MESSAGE,
  INTEGRATION_DOCUMENT_REVISION_SOURCE_SCHEMA_VERSION,
  assertIntegrationAnalysisPlanner,
  assertIntegrationAnalysisPlannerActivation,
  integrationAnalysisPriorArtifactMessageBytes,
} from "./integration-analysis-planner.js";
import { INTEGRATION_ANALYSIS_COORDINATOR_SCHEMA_VERSION } from "./integration-analysis-coordinator.js";
import {
  INTEGRATION_ANALYSIS_MUTATION_RECOVERY_SCHEMA_VERSION,
  INTEGRATION_IDEMPOTENCY_MAX_WINDOW_MS,
  INTEGRATION_IDEMPOTENCY_REQUEST_HASH_ALGORITHM,
  assertPublicIntegrationResponse,
  projectPublicIntegrationResponse,
  sanitizePublicIntegrationRun,
  sanitizePublicIntegrationThread,
} from "./integration-api.js";
import { validateAgintiBrowserSession, validateAgintiPrincipalId } from "./integration-auth.js";
import { withDirectoryLock } from "./integration-durable-common.js";
import {
  AGENT_WORKER_SCHEMA_VERSION,
  INTEGRATION_ANALYSIS_IMAGE_ATTACHMENT_BYTES_LIMIT,
  INTEGRATION_ANALYSIS_IMAGE_ATTACHMENT_COUNT_LIMIT,
  INTEGRATION_ANALYSIS_IMAGE_ATTACHMENT_MEDIA_TYPES,
  INTEGRATION_ANALYSIS_IMAGE_ATTACHMENT_REQUEST_TIMEOUT_MS,
  INTEGRATION_ANALYSIS_IMAGE_ATTACHMENT_TOTAL_BYTES_LIMIT,
  INTEGRATION_MAXIMUM_SEARCH_SOURCES,
  INTEGRATION_RPC_PATHS,
  canonicalJson,
  contractDigest,
  integrationBoundedInteger,
  integrationBoundedText,
  integrationExactKeys,
  integrationRpcPathIsMutation,
  validateIntegrationSearch,
  validateIntegrationInference,
  validateIntegrationIdempotencyKey,
  validateIntegrationImageAttachments,
  validateIntegrationArtifactId,
  validateIntegrationRunId,
  validateIntegrationThreadId,
} from "./integration-policy.js";
import {
  INTEGRATION_ANALYSIS_ATTACHMENT_REFERENCE_PREFIX,
  INTEGRATION_ANALYSIS_VISION_ACTIVATION_SCHEMA_VERSION,
  INTEGRATION_ANALYSIS_VISION_MODEL,
  INTEGRATION_ANALYSIS_VISION_MAX_PNG_WORK_BYTES,
  assertIntegrationAnalysisVisionAttachmentSetWork,
  assertIntegrationAnalysisVisionActivation,
  assertIntegrationAnalysisVisionClient,
  inspectIntegrationAnalysisImageBytes,
} from "./integration-analysis-vision.js";
import {
  PUBLIC_INTEGRATION_EVENT_LEDGER_VERSION,
  createPublicIntegrationEvent,
  validatePublicIntegrationEvent,
} from "./integration-events.js";
import {
  INTEGRATION_ANALYSIS_STATE_PERSISTENCE_MODES,
  INTEGRATION_ANALYSIS_STATE_STORAGE_V2,
  INTEGRATION_ANALYSIS_STATE_STORAGE_V3,
  integrationAnalysisStateStorageVersion,
} from "./integration-analysis-state-persistence.js";
import { redactIntegrationTextPaths } from "./integration-conversation-text.js";
import {
  INTEGRATION_ANALYSIS_PRIOR_ARTIFACT_AUTHORITY_POLICY,
  INTEGRATION_ANALYSIS_SESSION_SCHEMA_VERSION,
} from "./integration-analysis-session-contract.js";

export { INTEGRATION_ANALYSIS_SESSION_SCHEMA_VERSION } from "./integration-analysis-session-contract.js";
export const INTEGRATION_ANALYSIS_SESSION_STORAGE_VERSION = INTEGRATION_ANALYSIS_STATE_STORAGE_V3;
const LEGACY_INTEGRATION_ANALYSIS_SESSION_STORAGE_VERSION = INTEGRATION_ANALYSIS_STATE_STORAGE_V2;
export const DEFAULT_INTEGRATION_ANALYSIS_STATE_ROOT = "/var/lib/agintiflow-integration/analysis";
export const INTEGRATION_ANALYSIS_STARTUP_RECOVERY_SCHEMA_VERSION =
  "aginti-integration-analysis-startup-recovery-v1";
export const INTEGRATION_ANALYSIS_STARTUP_RECOVERY_TIMEOUT_MS = 180_000;
const INTEGRATION_ANALYSIS_THREAD_COMPACTION_SCHEMA_VERSION =
  "aginti-integration-analysis-thread-compaction-v1";

export const INTEGRATION_ANALYSIS_SESSION_LIMITS = Object.freeze({
  maximumScopes: 1024,
  maximumThreadsPerScope: 128,
  maximumRunsPerScope: 512,
  maximumMessagesPerThread: 256,
  maximumMessageCharactersPerThread: 256_000,
  maximumEventsPerRun: 512,
  maximumArtifactsPerRun: 32,
  maximumArtifactsPerScope: 1024,
  maximumMutationReceiptsPerScope: 1024,
  maximumDocumentDeletionIntentsPerScope: 32,
  maximumMutationReceiptResponseBytes: 256 * 1024,
  maximumStateBytes: 4 * 1024 * 1024,
  maximumPromptBytes: 32 * 1024,
  maximumConversationMessages: 24,
  maximumConversationMessageBytes: 8 * 1024,
  maximumConversationBytes: 48 * 1024,
  threadCompactionMessageTrigger: 160,
  threadCompactionCharacterTrigger: 160_000,
  threadCompactionRetainedMessages: 64,
  threadCompactionRetainedCharacters: 96_000,
  maximumCompactedMemoryMessages: 32,
  maximumCompactedMemoryMessageBytes: 1024,
  maximumCompactedMemoryBytes: 32 * 1024,
  maximumAttachmentsPerMessage: INTEGRATION_ANALYSIS_IMAGE_ATTACHMENT_COUNT_LIMIT,
  maximumAttachmentBytesEach: INTEGRATION_ANALYSIS_IMAGE_ATTACHMENT_BYTES_LIMIT,
  maximumAttachmentBytesPerMessage: INTEGRATION_ANALYSIS_IMAGE_ATTACHMENT_TOTAL_BYTES_LIMIT,
  maximumRetainedAttachmentBlobsPerScope: 512,
  maximumRetainedAttachmentBytesPerScope: 256 * 1024 * 1024,
  maximumRetainedAttachmentBlobsGlobal: 2048,
  maximumRetainedAttachmentBytesGlobal: 512 * 1024 * 1024,
  minimumFreeBytesAfterAttachmentWrite: 512 * 1024 * 1024,
  maximumPriorArtifacts: INTEGRATION_ANALYSIS_MAX_PRIOR_ARTIFACTS,
  maximumPriorArtifactJsonBytes: INTEGRATION_ANALYSIS_MAX_PRIOR_ARTIFACT_JSON_BYTES,
  maximumPriorContextBytes: INTEGRATION_ANALYSIS_MAX_PRIOR_CONTEXT_BYTES,
  maximumConcurrentPlannerRuns: 2,
  maximumQueuedPlannerRuns: 16,
  maximumQueuedPlannerRunsPerScope: 4,
});

const ZERO_DIGEST = "0".repeat(64);
const RECOVERED_DOCUMENT_SUCCESS_TEXT = "The TeX source and compiled PDF are ready below.";
const RECOVERED_FILE_SUCCESS_TEXT = "The verified files are ready below.";
const TERMINAL_RUN_STATUSES = new Set(["completed", "failed", "cancelled"]);
const TERMINAL_DOCUMENT_DELETION_STATUSES = new Set(["committed", "absent"]);
const TERMINAL_EVENT_TYPES = new Set(["run.completed", "run.failed", "run.cancelled"]);
const TOOL_TERMINAL_EVENT_TYPES = new Set(["tool.completed", "tool.failed"]);
const SUCCESSFUL_EXECUTION_STATUSES = new Set(["succeeded", "completed"]);
const EXECUTION_STATES = new Set([
  "starting",
  "queued",
  "running",
  "succeeded",
  "completed",
  "failed",
  "timed_out",
  "output_limited",
  "cancelled",
  "sandbox_error",
  "artifact_invalid",
  "termination_unproven",
  "worker_error",
]);
const RUN_SCHEDULING_STATES = new Set(["starting", "queued", "running", "terminal"]);
const SESSION_BRAND = new WeakSet();
const SESSION_METADATA = new WeakMap();
const MESSAGE_DIGEST_VERSION = "aginti-analysis-public-message-v1";
const ATTACHMENT_REFERENCE_ID_DOMAIN = "aginti-analysis-attachment-reference-v1";
const ATTACHMENT_BLOB_DIRECTORY = "attachments";
const ATTACHMENT_BLOB_FILE_PATTERN = /^aimg_[a-f0-9]{64}\.bin$/u;
const ATTACHMENT_BLOB_TEMP_PATTERN = /^\.aimg_[a-f0-9]{64}\.[1-9][0-9]{0,11}\.[a-f0-9]{24}\.tmp$/u;
const STATE_FILE_TEMP_PATTERN = /^\.state\.([1-9][0-9]{0,11})\.[a-f0-9]{24}\.tmp$/u;
const STATE_SCOPE_TEMP_PATTERN = /^\.scope\.([a-f0-9]{64})\.([1-9][0-9]{0,11})\.[a-f0-9]{24}\.tmp$/u;
const ATTACHMENT_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:-]{15,127}$/u;
const STATE_SCOPE_DIGEST_VERSION = "aginti-analysis-state-scope-v1";
const MUTATION_RECEIPT_SCHEMA_VERSION = "aginti-analysis-mutation-receipt-v1";
export const INTEGRATION_ANALYSIS_ATTACHMENT_AUTHORITY_SCHEMA_VERSION =
  "aginti-analysis-attachment-authority-v1";
const DOCUMENT_COMMIT_INTENT_SCHEMA_VERSION = "aginti-document-commit-intent-v2";
const DOCUMENT_COMPILE_INTENT_SCHEMA_VERSION = "aginti-document-compile-intent-v3";
const LEGACY_DOCUMENT_COMMIT_INTENT_SCHEMA_VERSION = "aginti-document-commit-intent-v1";
const DOCUMENT_COMMIT_INTENT_MANIFEST_SCHEMA_VERSION = "aginti-document-commit-intent-manifest-v2";
const DOCUMENT_REVISION_LINEAGE_SCHEMA_VERSION = "aginti-document-revision-lineage-v1";
const DOCUMENT_DELETION_INTENT_SCHEMA_VERSION = "aginti-document-deletion-intent-v1";
const FILE_PUBLISH_INTENT_SCHEMA_VERSION = "aginti-file-publish-intent-v1";
const FILE_COMMIT_INTENT_SCHEMA_VERSION = "aginti-file-commit-intent-v1";
const FILE_DELETION_INTENT_SCHEMA_VERSION = "aginti-file-deletion-intent-v1";
const LEGACY_V2_STATE_KEYS = Object.freeze([
  "schemaVersion",
  "scope",
  "revision",
  "threads",
  "runs",
  "artifacts",
  "mutationReceipts",
]);
const LEGACY_V2_RUN_KEYS = Object.freeze([
  "id",
  "threadId",
  "previousRunId",
  "principalId",
  "browserSessionId",
  "browserSessionPolicy",
  "status",
  "schedulingState",
  "createdAt",
  "startedAt",
  "completedAt",
  "cancelRequestedAt",
  "output",
  "error",
  "authority",
  "inputMessageId",
  "events",
]);
const PRIVATE_PATH_PATTERN =
  /(?:^|[\s("'`<>\[{=])(?:file:\/\/\/[^\s"'`<>)\]}]+|\/(?!\/)[^\s"'`<>)\]}]+|[A-Za-z]:[\\/][^\s"'`<>)\]}]+|\\\\[^\\/\s"'`<>)\]}]+\\[^\s"'`<>)\]}]+)/giu;
const O_NOFOLLOW = Number(fsConstants.O_NOFOLLOW || 0);
const FATAL_UTF8_DECODER = new TextDecoder("utf-8", { fatal: true });

export class IntegrationAnalysisSessionError extends Error {
  constructor(code, message, { status = 500, cause } = {}) {
    super(message, cause === undefined ? undefined : { cause });
    this.name = "IntegrationAnalysisSessionError";
    this.code = code;
    this.publicCode = code;
    this.status = status;
    this.statusCode = status;
  }
}

function fail(code, message, { status = 500, cause } = {}) {
  throw new IntegrationAnalysisSessionError(code, message, { status, cause });
}

function corrupt(cause) {
  fail("ANALYSIS_STATE_CORRUPT", "Durable analysis state failed integrity validation.", {
    status: 503,
    cause,
  });
}

function unavailable(cause) {
  fail("ANALYSIS_STATE_UNAVAILABLE", "Durable analysis state is unavailable.", {
    status: 503,
    cause,
  });
}

function notFound(label) {
  fail("NOT_FOUND", `${label} was not found.`, { status: 404 });
}

function conflict(code, message) {
  fail(code, message, { status: 409 });
}

function compareText(left, right) {
  if (left === right) return 0;
  return left < right ? -1 : 1;
}

function exact(value, allowed, required, label) {
  return integrationExactKeys(value, allowed, label, required);
}

function attachmentStoragePolicy(value, { testOnly }) {
  const fixed = Object.freeze({
    maximumRetainedBlobsGlobal:
      INTEGRATION_ANALYSIS_SESSION_LIMITS.maximumRetainedAttachmentBlobsGlobal,
    maximumRetainedBytesGlobal:
      INTEGRATION_ANALYSIS_SESSION_LIMITS.maximumRetainedAttachmentBytesGlobal,
    minimumFreeBytesAfterWrite:
      INTEGRATION_ANALYSIS_SESSION_LIMITS.minimumFreeBytesAfterAttachmentWrite,
  });
  if (value === undefined) return fixed;
  if (!testOnly) {
    fail("ANALYSIS_CONFIGURATION_INVALID", "Attachment storage policy is fixed in production.", {
      status: 500,
    });
  }
  const candidate = exact(
    value,
    ["maximumRetainedBlobsGlobal", "maximumRetainedBytesGlobal", "minimumFreeBytesAfterWrite"],
    ["maximumRetainedBlobsGlobal", "maximumRetainedBytesGlobal", "minimumFreeBytesAfterWrite"],
    "test attachment storage policy"
  );
  for (const [key, minimum, maximum] of [
    ["maximumRetainedBlobsGlobal", 1, fixed.maximumRetainedBlobsGlobal],
    ["maximumRetainedBytesGlobal", 16, fixed.maximumRetainedBytesGlobal],
    ["minimumFreeBytesAfterWrite", 0, fixed.minimumFreeBytesAfterWrite],
  ]) {
    if (!Number.isSafeInteger(candidate[key]) || candidate[key] < minimum || candidate[key] > maximum) {
      fail("ANALYSIS_CONFIGURATION_INVALID", `Test attachment storage policy ${key} is invalid.`, {
        status: 500,
      });
    }
  }
  return Object.freeze({ ...candidate });
}

function exactState(value, allowed, required, label) {
  try {
    return exact(value, allowed, required, label);
  } catch (error) {
    corrupt(error);
  }
}

function canonicalTimestamp(value, label) {
  const text = integrationBoundedText(value, label, 40, { minimum: 20 });
  const timestamp = Date.parse(text);
  if (!Number.isFinite(timestamp) || new Date(timestamp).toISOString() !== text) {
    fail("INVALID_REQUEST", `${label} must be a canonical UTC timestamp.`, { status: 400 });
  }
  return text;
}

function stateTimestamp(value, label) {
  try {
    return canonicalTimestamp(value, label);
  } catch (error) {
    corrupt(error);
  }
}

function digest(value, label) {
  if (typeof value !== "string" || !/^[a-f0-9]{64}$/u.test(value)) {
    fail("INVALID_REQUEST", `${label} is invalid.`, { status: 400 });
  }
  return value;
}

function stateDigest(value, label) {
  try {
    return digest(value, label);
  } catch (error) {
    corrupt(error);
  }
}

function publicText(value, label, options) {
  const maximum = 32_000;
  const checked = integrationBoundedText(String(value ?? ""), label, maximum);
  const redacted = redactIntegrationTextPaths(checked, PRIVATE_PATH_PATTERN, options);
  return redacted.length <= maximum ? redacted : redacted.slice(0, maximum);
}

function conversationText(value, label) {
  return publicText(value, label, { conversation: true });
}

function publicErrorCode(error) {
  const code = String(error?.publicCode || error?.code || "ANALYSIS_FAILED").trim();
  return /^[A-Z][A-Z0-9_]{0,95}$/u.test(code) ? code : "ANALYSIS_FAILED";
}

function publicFailureMessage(error, code = publicErrorCode(error)) {
  const plannerMessage = String(error?.message || "");
  if (code === "ANALYSIS_EXPLICIT_PYTHON_INVALID") {
    return "Python was not run because the request was ambiguous or malformed. Use exactly one fenced block labelled python and a direct instruction such as ‘Run this code.’";
  }
  if (code === "ANALYSIS_PLOT_ARTIFACT_REQUIRED") {
    return "Python ran, but it did not produce the requested plot. Call emit_plot(...) and resume with corrected code.";
  }
  if (code === "ANALYSIS_DOCUMENT_ARTIFACT_REQUIRED") {
    return "The requested TeX source and structurally valid PDF were not both produced, so this run was not marked complete.";
  }
  if (code === "ANALYSIS_DOCUMENT_SOURCE_REQUIRED") {
    return "No previously committed TeX source exists in this browser session and thread, so no replacement files were created.";
  }
  if (code === "ANALYSIS_DOCUMENT_TARGET_REQUIRED") {
    return "The immediately preceding completed answer was not the document. Name the prior TeX/PDF document explicitly before requesting another revision.";
  }
  if (code === "ANALYSIS_DOCUMENT_SOURCE_GONE") {
    return "The previously committed TeX source was deleted or expired, so no replacement files were created.";
  }
  if (code === "ANALYSIS_DOCUMENT_SOURCE_INTEGRITY_FAILED") {
    return "The previously committed TeX source failed its length, digest, or UTF-8 integrity check, so no replacement files were created.";
  }
  if (code === "ANALYSIS_DOCUMENT_SOURCE_UNAVAILABLE") {
    return "The private workstation document source is temporarily unavailable, so no replacement files were created. Resume this run after the route recovers.";
  }
  if (code === "ANALYSIS_DOCUMENT_WORKER_UNAVAILABLE") {
    return "The private workstation document compiler is temporarily unavailable, so no TeX or PDF files were created. Resume this run after the route recovers.";
  }
  if (code === "ANALYSIS_EXECUTION_FAILED") {
    if (plannerMessage === "The requested Python execution timed out.") {
      return "Python execution timed out after 10 seconds. Reduce the work or split it into smaller steps, then resume.";
    }
    if (plannerMessage === "The requested Python uses packages unavailable in the bounded standard-library runtime.") {
      return "Python was not run because this execution sandbox supports the standard library only. Remove third-party imports, then resume.";
    }
    return "Python execution failed. Check the code for syntax or runtime errors and unavailable packages, then resume with corrected code.";
  }
  if (code === "ANALYSIS_MODEL_UNAVAILABLE") {
    return "The local analysis model is temporarily unavailable. Resume this run to try again.";
  }
  if (code === "ANALYSIS_PYTHON_TOOL_REQUIRED" || code === "ANALYSIS_TOOL_REQUIRED") {
    return "The agent could not form a valid bounded Python execution request. Make the run instruction explicit, then resume.";
  }
  if (code === "ANALYSIS_CONTEXT_BUDGET_EXCEEDED") {
    if (plannerMessage === INTEGRATION_DOCUMENT_REVISION_CONTEXT_BUDGET_MESSAGE) {
      return "The exact previously committed TeX source and requested revision do not fit the local analysis context, so no replacement files were created.";
    }
    return "This request is too large for the local analysis context. Shorten it or split it into smaller steps, then resume.";
  }
  if (code === "GROUNDED_SEARCH_NO_USABLE_SOURCES") {
    return "Search completed, but no safe evidence sources were available. Resume to try again or choose another search mode.";
  }
  if (code.startsWith("GROUNDED_SEARCH_")) {
    return "Grounded search is temporarily unavailable. Your prompt and search settings were preserved; resume this run to try again.";
  }
  if (code === "DEEP_RESEARCH_NO_USABLE_SOURCES") {
    return "Deep research completed, but no safe evidence sources were available. Resume to try again or use a narrower question.";
  }
  if (code.startsWith("DEEP_RESEARCH_")) {
    return "Deep research did not complete. Your prompt and research settings were preserved; resume this run to try again.";
  }
  return "Analysis could not be completed. You can resume this run.";
}

function byteLength(value) {
  return Buffer.byteLength(String(value || ""), "utf8");
}

function clipUtf8(value, maximumBytes) {
  const text = String(value || "");
  if (byteLength(text) <= maximumBytes) return text;
  let output = "";
  let bytes = 0;
  for (const character of text) {
    const next = byteLength(character);
    if (bytes + next > maximumBytes) break;
    output += character;
    bytes += next;
  }
  return output;
}

function normalizePrompt(value) {
  const prompt = integrationBoundedText(value, "analysis prompt", 32_000, { minimum: 1 }).trim();
  if (!prompt) fail("INVALID_REQUEST", "Analysis prompt must not be blank.", { status: 400 });
  if (byteLength(prompt) > INTEGRATION_ANALYSIS_SESSION_LIMITS.maximumPromptBytes) {
    fail("ANALYSIS_INPUT_TOO_LARGE", "Analysis prompt exceeds the durable analysis input limit.", { status: 413 });
  }
  return prompt;
}

function normalizeTitle(value) {
  const title = integrationBoundedText(value, "thread title", 120, {
    minimum: 1,
    presentational: true,
  }).trim();
  if (!title) fail("INVALID_REQUEST", "Thread title must not be blank.", { status: 400 });
  return title;
}

function normalizeStateRoot(value, { testOnly = false } = {}) {
  const root = String(value || DEFAULT_INTEGRATION_ANALYSIS_STATE_ROOT);
  if (!root || root.includes("\u0000") || !path.isAbsolute(root) || path.normalize(root) !== root || root === path.parse(root).root) {
    fail("ANALYSIS_CONFIGURATION_INVALID", "Analysis state root must be one canonical absolute directory.", {
      status: 500,
    });
  }
  if (!testOnly && (root === "/tmp" || root.startsWith("/tmp/") || root === "/var/tmp" || root.startsWith("/var/tmp/"))) {
    fail("ANALYSIS_CONFIGURATION_INVALID", "Production analysis state may not use a temporary directory.", {
      status: 500,
    });
  }
  return root;
}

function normalizeScopeFromContext(context = {}) {
  const principalId = validateAgintiPrincipalId(context.principalId ?? context.principal?.id);
  const browserSessionId = validateAgintiBrowserSession(context.browserSessionId ?? context.browserSession?.id);
  if (context.principalId && context.principal?.id && context.principalId !== context.principal.id) notFound("Scope");
  if (context.browserSessionId && context.browserSession?.id && context.browserSessionId !== context.browserSession.id) notFound("Scope");
  return Object.freeze({ principalId, browserSessionId });
}

function scopeWithRun(scope, threadId, runId) {
  return Object.freeze({
    principalId: scope.principalId,
    browserSessionId: scope.browserSessionId,
    threadId: validateIntegrationThreadId(threadId),
    runId: validateIntegrationRunId(runId),
  });
}

function scopeDigest(scope) {
  return contractDigest({
    schemaVersion: STATE_SCOPE_DIGEST_VERSION,
    principalId: scope.principalId,
    browserSessionId: scope.browserSessionId,
  });
}

function mutationReceiptId(scope, pathname, idempotencyKeyDigest) {
  return contractDigest({
    schemaVersion: MUTATION_RECEIPT_SCHEMA_VERSION,
    principalId: scope.principalId,
    browserSessionId: scope.browserSessionId,
    pathname,
    idempotencyKeyDigest,
  });
}

function mutationReceiptDigest(scope, receipt) {
  return contractDigest({
    schemaVersion: receipt.schemaVersion,
    id: receipt.id,
    principalId: scope.principalId,
    browserSessionId: scope.browserSessionId,
    pathname: receipt.pathname,
    requestHash: receipt.requestHash,
    idempotencyKeyDigest: receipt.idempotencyKeyDigest,
    createdAt: receipt.createdAt,
    expiresAt: receipt.expiresAt,
    response: receipt.response,
  });
}

function normalizedMutationIdentity(scope, pathname, payload, context, { required }) {
  if (!context?.requestHash && !context?.idempotencyKeyDigest && !context?.idempotencyKey) {
    if (!required) return null;
    fail("ANALYSIS_MUTATION_IDENTITY_REQUIRED", "Durable mutation identity is required.", { status: 503 });
  }
  if (!integrationRpcPathIsMutation(pathname) || context.pathname !== pathname) {
    fail("ANALYSIS_MUTATION_IDENTITY_INVALID", "Durable mutation path identity is invalid.", { status: 400 });
  }
  const idempotencyKey = validateIntegrationIdempotencyKey(context.idempotencyKey);
  const idempotencyKeyDigest = crypto.createHash("sha256").update(idempotencyKey, "utf8").digest("hex");
  if (context.idempotencyKeyDigest !== idempotencyKeyDigest) {
    fail("ANALYSIS_MUTATION_IDENTITY_INVALID", "Durable mutation key identity is invalid.", { status: 400 });
  }
  const requestHash = contractDigest({
    algorithm: INTEGRATION_IDEMPOTENCY_REQUEST_HASH_ALGORITHM,
    principalId: scope.principalId,
    browserSessionId: scope.browserSessionId,
    operation: pathname,
    request: payload,
  });
  if (context.requestHash !== requestHash) {
    fail("ANALYSIS_MUTATION_IDENTITY_INVALID", "Durable mutation request identity is invalid.", { status: 400 });
  }
  return Object.freeze({ pathname, requestHash, idempotencyKeyDigest });
}

function publicProjectionContext(scope) {
  return Object.freeze({
    principal: Object.freeze({ id: scope.principalId }),
    browserSession: Object.freeze({ id: scope.browserSessionId }),
  });
}

function projectedMutationResponse(scope, identity, payload, result) {
  let response;
  try {
    response = projectPublicIntegrationResponse(
      identity.pathname,
      result,
      payload,
      publicProjectionContext(scope)
    );
    response = assertPublicIntegrationResponse(identity.pathname, response);
  } catch (error) {
    fail("ANALYSIS_MUTATION_RESPONSE_INVALID", "Durable mutation response is not publicly recoverable.", {
      status: 503,
      cause: error,
    });
  }
  const serialized = canonicalJson(response);
  if (Buffer.byteLength(serialized, "utf8") > INTEGRATION_ANALYSIS_SESSION_LIMITS.maximumMutationReceiptResponseBytes) {
    fail("ANALYSIS_MUTATION_RESPONSE_TOO_LARGE", "Durable mutation response exceeds its recovery limit.", {
      status: 409,
    });
  }
  return JSON.parse(serialized);
}

function appendMutationReceipt(state, scope, identity, response, createdAt) {
  const nowMs = Date.parse(createdAt);
  state.mutationReceipts = state.mutationReceipts.filter(
    (receipt) => Date.parse(receipt.expiresAt) > nowMs
  );
  const id = mutationReceiptId(scope, identity.pathname, identity.idempotencyKeyDigest);
  const existing = state.mutationReceipts.find((receipt) => receipt.id === id);
  if (existing) {
    if (existing.requestHash !== identity.requestHash) {
      conflict("IDEMPOTENCY_CONFLICT", "The durable mutation key belongs to a different request.");
    }
    fail("ANALYSIS_MUTATION_ALREADY_COMMITTED", "The durable mutation was already committed; replay its receipt.", {
      status: 503,
    });
  }
  if (state.mutationReceipts.length >= INTEGRATION_ANALYSIS_SESSION_LIMITS.maximumMutationReceiptsPerScope) {
    conflict("ANALYSIS_MUTATION_RECEIPT_CAPACITY_EXHAUSTED", "Durable mutation receipt capacity is exhausted.");
  }
  const expiresAt = new Date(nowMs + INTEGRATION_IDEMPOTENCY_MAX_WINDOW_MS).toISOString();
  const receipt = {
    schemaVersion: MUTATION_RECEIPT_SCHEMA_VERSION,
    id,
    pathname: identity.pathname,
    requestHash: identity.requestHash,
    idempotencyKeyDigest: identity.idempotencyKeyDigest,
    createdAt,
    expiresAt,
    response,
    digest: "",
  };
  receipt.digest = mutationReceiptDigest(scope, receipt);
  state.mutationReceipts.push(receipt);
  return receipt;
}

function mutationRecoveryAuthority() {
  const unsigned = Object.freeze({
    schemaVersion: INTEGRATION_ANALYSIS_MUTATION_RECOVERY_SCHEMA_VERSION,
    owner: "aginti",
    durable: true,
    atomicWithMutation: true,
    principalBound: true,
    browserSessionBound: true,
    pathnameBound: true,
    requestHashBound: true,
    idempotencyKeyDigestBound: true,
    blindRedispatch: false,
    exactPublicResponse: true,
  });
  return Object.freeze({ ...unsigned, digest: contractDigest(unsigned) });
}

function attachmentAuthority(visionActivation, stateRoot) {
  if (visionActivation === undefined) return null;
  const unsigned = Object.freeze({
    schemaVersion: INTEGRATION_ANALYSIS_ATTACHMENT_AUTHORITY_SCHEMA_VERSION,
    owner: "aginti",
    ready: true,
    transport: "inline-base64",
    acceptedMediaTypes: INTEGRATION_ANALYSIS_IMAGE_ATTACHMENT_MEDIA_TYPES,
    maximumCount: INTEGRATION_ANALYSIS_IMAGE_ATTACHMENT_COUNT_LIMIT,
    maximumBytesEach: INTEGRATION_ANALYSIS_IMAGE_ATTACHMENT_BYTES_LIMIT,
    maximumBytesTotal: INTEGRATION_ANALYSIS_IMAGE_ATTACHMENT_TOTAL_BYTES_LIMIT,
    maximumRetainedBlobsGlobal:
      INTEGRATION_ANALYSIS_SESSION_LIMITS.maximumRetainedAttachmentBlobsGlobal,
    maximumRetainedBytesGlobal:
      INTEGRATION_ANALYSIS_SESSION_LIMITS.maximumRetainedAttachmentBytesGlobal,
    minimumFreeBytesAfterWrite:
      INTEGRATION_ANALYSIS_SESSION_LIMITS.minimumFreeBytesAfterAttachmentWrite,
    requestTimeoutMs: INTEGRATION_ANALYSIS_IMAGE_ATTACHMENT_REQUEST_TIMEOUT_MS,
    maximumConcurrentVisionRuns: 1,
    model: INTEGRATION_ANALYSIS_VISION_MODEL,
    persistence: "retained-reference-v1",
    stateRootDigest: contractDigest({ stateRoot }),
    visionActivationSchemaVersion: INTEGRATION_ANALYSIS_VISION_ACTIVATION_SCHEMA_VERSION,
    visionActivationDigest: visionActivation.digest,
    requestHashBound: true,
    idempotencyReplayBound: true,
    principalBound: true,
    browserSessionBound: true,
    threadBound: true,
    runBound: true,
    orderedReferences: true,
    privateBinaryBlobs: true,
    publicDescriptorsContainBytes: false,
    publicDescriptorsContainPaths: false,
    atomicBlobFsyncRename: true,
    directoryFsync: true,
    exactBlobIntegrityRevalidatedBeforeInference: true,
    exclusiveServiceLifetimeLock: true,
    crossProcessSafe: true,
    globalCapacitySerialized: true,
    filesystemFreeSpaceCheckedBeforeAndAfterWrite: true,
    orphanCleanupUnderExclusiveLock: true,
    deletionReclaimsUnreferencedBlobs: true,
    hostedFallback: false,
  });
  return Object.freeze({ ...unsigned, digest: contractDigest(unsigned) });
}

function initialState(scope) {
  return {
    schemaVersion: INTEGRATION_ANALYSIS_SESSION_STORAGE_VERSION,
    scope: {
      principalId: scope.principalId,
      browserSessionId: scope.browserSessionId,
      browserSessionPolicy: "same-browser-session",
    },
    revision: 1,
    threads: [],
    runs: [],
    artifacts: [],
    documentCommitIntents: [],
    documentDeletionIntents: [],
    mutationReceipts: [],
  };
}

function newThreadId() {
  return `thr_${crypto.randomUUID()}`;
}

function newRunId() {
  return `run_${crypto.randomUUID()}`;
}

function newMessageId() {
  return `msg_${crypto.randomUUID().replaceAll("-", "")}`;
}

function attachmentReferenceId(scope, threadId, runId, attachment) {
  return `${INTEGRATION_ANALYSIS_ATTACHMENT_REFERENCE_PREFIX}${contractDigest({
    domain: ATTACHMENT_REFERENCE_ID_DOMAIN,
    principalId: scope.principalId,
    browserSessionId: scope.browserSessionId,
    threadId: validateIntegrationThreadId(threadId),
    runId: validateIntegrationRunId(runId),
    attachmentId: attachment.attachmentId,
    mediaType: attachment.mediaType,
    byteLength: attachment.byteLength,
    width: attachment.width,
    height: attachment.height,
    sha256: attachment.sha256,
  })}`;
}

function publicAttachmentDescriptor(attachment) {
  return Object.freeze({
    attachmentId: attachment.attachmentId,
    mediaType: attachment.mediaType,
    byteLength: attachment.byteLength,
    width: attachment.width,
    height: attachment.height,
    sha256: attachment.sha256,
  });
}

function publicMessageRecord(message) {
  return Object.freeze({
    id: message.id,
    role: message.role,
    content: message.content,
    runId: message.runId,
    createdAt: message.createdAt,
    digest: message.digest,
    ...(message.attachments === undefined
      ? {}
      : { attachments: Object.freeze(message.attachments.map(publicAttachmentDescriptor)) }),
  });
}

function observeAttachmentBuffer(lifecycle, event, origin, bytes) {
  if (lifecycle === undefined) return;
  lifecycle(Object.freeze({ event, origin, bytes }));
}

function ownAttachmentBuffer(bytes, lifecycle, origin) {
  observeAttachmentBuffer(lifecycle, "owned", origin, bytes);
  return bytes;
}

function wipeAttachmentBuffer(bytes, lifecycle, origin) {
  if (!Buffer.isBuffer(bytes)) return;
  bytes.fill(0);
  observeAttachmentBuffer(lifecycle, "wiped", origin, bytes);
}

function wipeStagedAttachmentBuffers(attachments, lifecycle, origin) {
  for (const attachment of attachments || []) {
    wipeAttachmentBuffer(attachment?.bytes, lifecycle, origin);
  }
}

function decodeInlineAttachments(value, scope, threadId, runId, lifecycle) {
  if (value === undefined) return Object.freeze([]);
  let transport;
  try {
    transport = validateIntegrationImageAttachments(value);
  } catch (error) {
    fail("ANALYSIS_ATTACHMENT_INVALID", "Agent image attachments are invalid.", { status: 400, cause: error });
  }
  const attachments = [];
  let remainingPngWorkBytes = INTEGRATION_ANALYSIS_VISION_MAX_PNG_WORK_BYTES;
  try {
    for (const attachment of transport) {
      const bytes = ownAttachmentBuffer(
        Buffer.from(attachment.data, "base64"),
        lifecycle,
        "inline-decoded"
      );
      let facts;
      try {
        facts = inspectIntegrationAnalysisImageBytes(bytes, attachment.mediaType, {
          maximumPngWorkBytes: remainingPngWorkBytes,
        });
        remainingPngWorkBytes -= facts.pngWorkBytes || 0;
      } catch (error) {
        wipeAttachmentBuffer(bytes, lifecycle, "inline-decode-error");
        fail("ANALYSIS_ATTACHMENT_INVALID", "Agent image attachment bytes are invalid.", {
          status: Number(error?.statusCode || error?.status) || 400,
          cause: error,
        });
      }
      const descriptor = Object.freeze({
        attachmentId: attachment.attachmentId,
        mediaType: attachment.mediaType,
        byteLength: facts.byteLength,
        width: facts.width,
        height: facts.height,
        sha256: facts.sha256,
        referenceId: "",
      });
      attachments.push(Object.freeze({
        descriptor: Object.freeze({
          ...descriptor,
          referenceId: attachmentReferenceId(scope, threadId, runId, descriptor),
        }),
        bytes,
      }));
    }
    try {
      assertIntegrationAnalysisVisionAttachmentSetWork(
        attachments.map(({ descriptor }) => descriptor)
      );
    } catch (error) {
      fail("ANALYSIS_ATTACHMENT_INVALID", "Agent image set exceeds its decode-work bound.", {
        status: 400,
        cause: error,
      });
    }
    return Object.freeze(attachments);
  } catch (error) {
    wipeStagedAttachmentBuffers(attachments, lifecycle, "inline-decode-rollback");
    throw error;
  }
}

function validateStateAttachmentDescriptor(attachment, scope, threadId, runId, label) {
  exactState(
    attachment,
    ["attachmentId", "mediaType", "byteLength", "width", "height", "sha256", "referenceId"],
    ["attachmentId", "mediaType", "byteLength", "width", "height", "sha256", "referenceId"],
    label
  );
  if (
    typeof attachment.attachmentId !== "string" || !ATTACHMENT_ID_PATTERN.test(attachment.attachmentId) ||
    !INTEGRATION_ANALYSIS_IMAGE_ATTACHMENT_MEDIA_TYPES.includes(attachment.mediaType) ||
    !Number.isSafeInteger(attachment.byteLength) || attachment.byteLength < 16 ||
    attachment.byteLength > INTEGRATION_ANALYSIS_SESSION_LIMITS.maximumAttachmentBytesEach ||
    !Number.isSafeInteger(attachment.width) || attachment.width < 1 || attachment.width > 8192 ||
    !Number.isSafeInteger(attachment.height) || attachment.height < 1 || attachment.height > 8192 ||
    attachment.width * attachment.height > 20_000_000 ||
    typeof attachment.sha256 !== "string" || !/^[a-f0-9]{64}$/u.test(attachment.sha256) ||
    typeof attachment.referenceId !== "string" || !/^aimg_[a-f0-9]{64}$/u.test(attachment.referenceId) ||
    attachment.referenceId !== attachmentReferenceId(scope, threadId, runId, attachment)
  ) {
    corrupt();
  }
  return attachment;
}

function validateStateAttachments(value, scope, threadId, runId, role, label) {
  if (value === undefined) return;
  if (
    role !== "user" || !Array.isArray(value) || value.length < 1 ||
    value.length > INTEGRATION_ANALYSIS_SESSION_LIMITS.maximumAttachmentsPerMessage
  ) {
    corrupt();
  }
  const identifiers = new Set();
  let totalBytes = 0;
  for (let index = 0; index < value.length; index += 1) {
    const attachment = validateStateAttachmentDescriptor(
      value[index],
      scope,
      threadId,
      runId,
      `${label}[${index}]`
    );
    if (identifiers.has(attachment.attachmentId)) corrupt();
    identifiers.add(attachment.attachmentId);
    totalBytes += attachment.byteLength;
  }
  if (totalBytes > INTEGRATION_ANALYSIS_SESSION_LIMITS.maximumAttachmentBytesPerMessage) corrupt();
  try {
    assertIntegrationAnalysisVisionAttachmentSetWork(value);
  } catch (error) {
    corrupt(error);
  }
}

function messageDigest(threadId, message, previousDigest) {
  return contractDigest({
    schemaVersion: MESSAGE_DIGEST_VERSION,
    threadId,
    previousDigest,
    id: message.id,
    role: message.role,
    content: message.content,
    runId: message.runId,
    createdAt: message.createdAt,
    ...(message.attachments === undefined
      ? {}
      : { attachments: message.attachments.map(publicAttachmentDescriptor) }),
  });
}

function compactedMemoryEntry(message) {
  return {
    role: message.role,
    content: clipUtf8(
      message.content,
      INTEGRATION_ANALYSIS_SESSION_LIMITS.maximumCompactedMemoryMessageBytes
    ),
    runId: message.runId,
  };
}

function selectCompactedMemory(messages) {
  const maximum = INTEGRATION_ANALYSIS_SESSION_LIMITS.maximumCompactedMemoryMessages;
  const anchoredCount = Math.min(8, maximum);
  const indexed = messages.map((message, index) => ({ index, message: compactedMemoryEntry(message) }));
  const selectedIndexes = new Set([
    ...indexed.slice(0, anchoredCount).map(({ index }) => index),
    ...indexed.slice(-Math.max(0, maximum - anchoredCount)).map(({ index }) => index),
  ]);
  const selected = indexed.filter(({ index }) => selectedIndexes.has(index));
  let totalBytes = selected.reduce(({ bytes }, { message }) => ({
    bytes: bytes + byteLength(message.content),
  }), { bytes: 0 }).bytes;
  while (
    totalBytes > INTEGRATION_ANALYSIS_SESSION_LIMITS.maximumCompactedMemoryBytes &&
    selected.length > anchoredCount
  ) {
    const [removed] = selected.splice(anchoredCount, 1);
    totalBytes -= byteLength(removed.message.content);
  }
  return selected.map(({ message }) => message);
}

function threadCompactionStateDigest(threadId, compaction) {
  const { digest: _digest, ...unsigned } = compaction;
  return contractDigest({
    schemaVersion: INTEGRATION_ANALYSIS_THREAD_COMPACTION_SCHEMA_VERSION,
    threadId,
    compaction: unsigned,
  });
}

function compactedRunLineageDigest(state, threadId, runIds) {
  const runsById = new Map(state.runs.map((run) => [run.id, run]));
  return contractDigest({
    schemaVersion: INTEGRATION_ANALYSIS_THREAD_COMPACTION_SCHEMA_VERSION,
    threadId,
    runs: runIds.map((runId) => {
      const run = runsById.get(runId);
      if (!run || run.threadId !== threadId) corrupt();
      return {
        id: run.id,
        previousRunId: run.previousRunId,
        lineagePreviousRunId: run.lineagePreviousRunId,
        inputMessageId: run.inputMessageId,
        status: run.status,
        createdAt: run.createdAt,
        completedAt: run.completedAt,
        outputDigest: contractDigest({ output: run.output }),
        searchDigest: contractDigest({ search: run.search ?? null }),
        ...(run.inference === undefined ? {} : { inferenceDigest: contractDigest(run.inference) }),
      };
    }),
  });
}

function lastThreadCompactionDigest(threadId, compaction) {
  const { digest: _digest, ...counters } = compaction.lastCompaction;
  return contractDigest({
    schemaVersion: INTEGRATION_ANALYSIS_THREAD_COMPACTION_SCHEMA_VERSION,
    threadId,
    transition: compaction.transition,
    anchorDigest: compaction.anchorDigest,
    totalCompactedMessages: compaction.totalCompactedMessages,
    compactedThroughRunId: compaction.compactedThroughRunId,
    compactedRunIds: compaction.compactedRunIds,
    lineageDigest: compaction.lineageDigest,
    messageProofsDigest: contractDigest({ messageProofs: compaction.messageProofs }),
    groundedSearchProofs: compaction.groundedSearchProofs,
    memoryDigest: contractDigest({ memory: compaction.memory }),
    counters,
  });
}

function refreshThreadCompactionDigest(thread) {
  if (thread.compaction === undefined) return;
  thread.compaction.digest = threadCompactionStateDigest(thread.id, thread.compaction);
}

function estimatedConversationTokens(messages) {
  const characters = messages.reduce((total, message) => total + message.content.length, 0);
  return Math.ceil(characters / 4);
}

function lineageRunIdsFromState(state, run) {
  const runsById = new Map(state.runs.map((candidate) => [candidate.id, candidate]));
  const lineage = new Set();
  let cursorId = run.lineagePreviousRunId;
  while (cursorId !== null) {
    if (lineage.has(cursorId)) corrupt();
    lineage.add(cursorId);
    const cursor = runsById.get(cursorId);
    if (!cursor || cursor.threadId !== run.threadId) corrupt();
    cursorId = cursor.lineagePreviousRunId;
  }
  return lineage;
}

function lineageHasRetainedImageContext(state, thread, lineagePreviousRunId) {
  if (lineagePreviousRunId === null) return false;
  const lineageRunIds = lineageRunIdsFromState(state, {
    threadId: thread.id,
    lineagePreviousRunId,
  });
  if (
    thread.messages.some(
      (message) =>
        lineageRunIds.has(message.runId) &&
        message.role === "user" &&
        (message.attachments?.length || 0) > 0
    )
  ) {
    return true;
  }
  return Boolean(
    thread.compaction?.activeImage &&
    lineageRunIds.has(thread.compaction.activeImage.runId)
  );
}

function compactThreadForNextRun(state, thread, prompt, statePersistenceMode) {
  if (statePersistenceMode !== INTEGRATION_ANALYSIS_STATE_PERSISTENCE_MODES.nativeV3) return null;
  const retainedCharacters = thread.messages.reduce((total, message) => total + message.content.length, 0);
  const requiresCompaction =
    thread.messages.length >= INTEGRATION_ANALYSIS_SESSION_LIMITS.threadCompactionMessageTrigger ||
    retainedCharacters >= INTEGRATION_ANALYSIS_SESSION_LIMITS.threadCompactionCharacterTrigger ||
    thread.messages.length > INTEGRATION_ANALYSIS_SESSION_LIMITS.maximumMessagesPerThread - 2 ||
    retainedCharacters + prompt.length + 32_000 >
      INTEGRATION_ANALYSIS_SESSION_LIMITS.maximumMessageCharactersPerThread;
  if (!requiresCompaction || thread.messages.length < 3) return null;

  let cutIndex = -1;
  for (let index = 1; index < thread.messages.length; index += 1) {
    if (thread.messages[index].role !== "user") continue;
    const suffix = thread.messages.slice(index);
    const suffixCharacters = suffix.reduce((total, message) => total + message.content.length, 0);
    if (
      suffix.length <= INTEGRATION_ANALYSIS_SESSION_LIMITS.threadCompactionRetainedMessages &&
      suffixCharacters <= INTEGRATION_ANALYSIS_SESSION_LIMITS.threadCompactionRetainedCharacters
    ) {
      cutIndex = index;
      break;
    }
  }
  if (cutIndex < 1) return null;

  const activeInputIndex = thread.lastRunId === null
    ? -1
    : thread.messages.findIndex(
      (message) => message.role === "user" && message.runId === thread.lastRunId
  );
  if (activeInputIndex < 0) corrupt();
  const activeRun = state.runs.find((run) => run.id === thread.lastRunId);
  if (!activeRun || activeRun.threadId !== thread.id) corrupt();
  const activeLineageRunIds = lineageRunIdsFromState(state, activeRun);
  const activeInputMessage = thread.messages[activeInputIndex];
  let activeImageSource = (activeInputMessage.attachments?.length || 0) > 0
    ? activeInputMessage
    : thread.messages
      .slice(0, activeInputIndex)
      .reverse()
      .find(
        (message) =>
          activeLineageRunIds.has(message.runId) &&
          message.role === "user" &&
          (message.attachments?.length || 0) > 0
      ) || null;
  if (
    activeImageSource === null &&
    thread.compaction?.activeImage &&
    activeLineageRunIds.has(thread.compaction.activeImage.runId)
  ) {
    activeImageSource = thread.compaction.activeImage;
  }
  const pruned = thread.messages.slice(0, cutIndex);
  const retained = thread.messages.slice(cutIndex);
  const previousMemory = thread.compaction?.memory || [];
  const memory = selectCompactedMemory([...previousMemory, ...pruned]);
  const sourceWasPruned = activeImageSource !== null &&
    (activeImageSource === thread.compaction?.activeImage ||
      pruned.some((message) => message.runId === activeImageSource.runId));
  const activeImage = sourceWasPruned
    ? {
        runId: activeImageSource.runId,
        attachments: activeImageSource.attachments.map((attachment) => ({ ...attachment })),
      }
    : null;
  const anchorDigest = pruned.at(-1).digest;
  const compactedThroughRunId = pruned.at(-1).runId;
  const compactedRunIds = [
    ...(thread.compaction?.compactedRunIds || []),
    ...pruned.filter((message) => message.role === "user").map((message) => message.runId),
  ];
  let proofPreviousDigest = thread.replay.anchorDigest;
  const newMessageProofs = pruned.map((message) => {
    const proof = {
      id: message.id,
      role: message.role,
      runId: message.runId,
      previousDigest: proofPreviousDigest,
      digest: message.digest,
      contentDigest: contractDigest({ content: message.content }),
      attachmentsDigest: contractDigest({
        attachments: (message.attachments || []).map(publicAttachmentDescriptor),
      }),
    };
    proofPreviousDigest = message.digest;
    return proof;
  });
  const messageProofs = [
    ...(thread.compaction?.messageProofs || []),
    ...newMessageProofs,
  ];
  const groundedSearchProofs = [
    ...(thread.compaction?.groundedSearchProofs || []),
    ...pruned
      .filter((message) => message.role === "user")
      .flatMap((message) => {
        const run = state.runs.find((candidate) => candidate.id === message.runId);
        if (!run || run.threadId !== thread.id) corrupt();
        if (run.search === undefined) return [];
        const domainConstraint = deriveIntegrationGroundedSearchDomainConstraint(message.content);
        const queryPlan = planIntegrationGroundedSearchQuery(
          message.content,
          run.search.mode,
          domainConstraint,
          run.searchQueryFragments
        );
        const authority = createIntegrationGroundedSearchArtifactAuthority({
          query: queryPlan.query,
          mode: run.search.mode,
          queryPlanDigest: queryPlan.digest,
          domainConstraintDigest: domainConstraint?.digest ?? null,
        });
        return [{
          runId: run.id,
          inputMessageId: message.id,
          inputMessageDigest: message.digest,
          promptDigest: contractDigest({ content: message.content }),
          query: queryPlan.query,
          mode: run.search.mode,
          queryPlanDigest: queryPlan.digest,
          domainConstraintDigest: domainConstraint?.digest ?? null,
          authorityDigest: contractDigest(authority),
        }];
      }),
  ];
  const totalCompactedMessages = (thread.compaction?.totalCompactedMessages || 0) + pruned.length;
  const tokensBefore = estimatedConversationTokens([...previousMemory, ...thread.messages]);
  const tokensAfter = estimatedConversationTokens([...memory, ...retained]);
  const transition = {
    previousCompactionDigest: thread.compaction?.digest || ZERO_DIGEST,
    previousAnchorDigest: thread.replay.anchorDigest,
    prunedMessagesDigest: contractDigest({ messages: newMessageProofs }),
  };
  const lastCompaction = {
    compactedMessages: pruned.length,
    tokensBefore,
    tokensAfter,
    digest: "",
  };
  const compaction = {
    schemaVersion: INTEGRATION_ANALYSIS_THREAD_COMPACTION_SCHEMA_VERSION,
    anchorDigest,
    totalCompactedMessages,
    compactedThroughRunId,
    compactedRunIds,
    lineageDigest: compactedRunLineageDigest(state, thread.id, compactedRunIds),
    messageProofs,
    groundedSearchProofs,
    memory,
    activeImage,
    transition,
    lastCompaction,
    digest: "",
  };
  lastCompaction.digest = lastThreadCompactionDigest(thread.id, compaction);
  compaction.digest = threadCompactionStateDigest(thread.id, compaction);
  thread.messages = retained;
  thread.replay.prunedMessageCount = totalCompactedMessages;
  thread.replay.anchorDigest = anchorDigest;
  thread.authority.lastCompaction = { ...lastCompaction };
  thread.compaction = compaction;
  // The compacted proof retains the accepted query and authority. Drop its
  // source excerpts together with the pruned original message.
  for (const message of pruned) {
    if (message.role === "user") {
      const run = state.runs.find((item) => item.id === message.runId);
      if (run) delete run.searchQueryFragments;
    }
  }
  return Object.freeze({ compactedMessages: pruned.length, tokensBefore, tokensAfter });
}

function appendMessage(thread, { role, content, runId, createdAt, attachments }) {
  if (thread.messages.length >= INTEGRATION_ANALYSIS_SESSION_LIMITS.maximumMessagesPerThread) {
    conflict("ANALYSIS_THREAD_FULL", "Thread message capacity is exhausted.");
  }
  const previousDigest = thread.messages.at(-1)?.digest || thread.replay.anchorDigest;
  const message = {
    id: newMessageId(),
    role,
    content: conversationText(content, "public message content"),
    runId: validateIntegrationRunId(runId),
    createdAt: canonicalTimestamp(createdAt, "public message createdAt"),
    ...(attachments === undefined || attachments.length === 0
      ? {}
      : { attachments: attachments.map((attachment) => ({ ...attachment })) }),
    digest: "",
  };
  message.digest = messageDigest(thread.id, message, previousDigest);
  thread.messages.push(message);
  thread.authority.contextDigest = message.digest;
  return message;
}

function touchThread(thread, timestamp, { status, lastRunId } = {}) {
  thread.revision += 1;
  thread.updatedAt = timestamp;
  thread.authority.runtimeRevision = thread.revision;
  if (status !== undefined) thread.status = status;
  if (lastRunId !== undefined) thread.lastRunId = lastRunId;
}

function appendEvent(run, type, payload, createdAt) {
  if (run.events.length >= INTEGRATION_ANALYSIS_SESSION_LIMITS.maximumEventsPerRun) {
    fail("ANALYSIS_EVENT_CAPACITY_EXHAUSTED", "Run event capacity is exhausted.", { status: 503 });
  }
  if (run.events.some((event) => TERMINAL_EVENT_TYPES.has(event.type))) {
    fail("ANALYSIS_EVENT_LEDGER_CLOSED", "Run event ledger is already terminal.", { status: 503 });
  }
  const previousHash = run.events.at(-1)?.hash || ZERO_DIGEST;
  const event = createPublicIntegrationEvent({
    threadId: run.threadId,
    runId: run.id,
    seq: run.events.length + 1,
    type,
    payload,
    createdAt,
    previousHash,
  });
  run.events.push(event);
  return event;
}

function runCursor(run) {
  return Object.freeze({
    firstSeq: 1,
    lastSeq: run.events.length,
    lastHash: run.events.at(-1)?.hash || ZERO_DIGEST,
    prunedThroughSeq: 0,
  });
}

function attachmentSourceMessageForInput(thread, inputIndex) {
  if (
    !Number.isSafeInteger(inputIndex) || inputIndex < 0 || inputIndex >= thread.messages.length ||
    thread.messages[inputIndex].role !== "user"
  ) {
    corrupt();
  }
  if ((thread.messages[inputIndex].attachments?.length || 0) > 0) {
    return thread.messages[inputIndex];
  }
  return thread.messages
    .slice(0, inputIndex)
    .reverse()
    .find((message) => message.role === "user" && (message.attachments?.length || 0) > 0) ||
    thread.compaction?.activeImage ||
    null;
}

function threadActiveImageContext(thread) {
  if (thread.activeImageContext !== undefined) return thread.activeImageContext === true;
  if (thread.lastRunId === null) return false;
  const inputIndex = thread.messages.findIndex(
    (message) => message.role === "user" && message.runId === thread.lastRunId
  );
  if (inputIndex < 0) corrupt();
  return attachmentSourceMessageForInput(thread, inputIndex) !== null;
}

function ownedThread(
  thread,
  { includeMessages = true, includeActiveImageContext = true } = {}
) {
  const activeImageContext = includeActiveImageContext && threadActiveImageContext(thread);
  const publicRecord = sanitizePublicIntegrationThread(
    {
      id: thread.id,
      title: thread.title,
      status: thread.status,
      revision: thread.revision,
      createdAt: thread.createdAt,
      updatedAt: thread.updatedAt,
      lastRunId: thread.lastRunId,
      ...(activeImageContext ? { activeImageContext: true } : {}),
      authority: thread.authority,
      replay: thread.replay,
      messages: includeMessages ? thread.messages.map(publicMessageRecord) : [],
    },
    { publicContract: true }
  );
  return Object.freeze({
    ...publicRecord,
    principalId: thread.principalId,
    browserSessionId: thread.browserSessionId,
    browserSessionPolicy: "same-browser-session",
  });
}

function ownedRun(run) {
  const publicRecord = sanitizePublicIntegrationRun(
    {
      id: run.id,
      threadId: run.threadId,
      previousRunId: run.previousRunId,
      status: run.status,
      createdAt: run.createdAt,
      startedAt: run.startedAt,
      completedAt: run.completedAt,
      cancelRequestedAt: run.cancelRequestedAt,
      output: run.output,
      error: run.error,
      authority: run.authority,
      eventCursor: runCursor(run),
    },
    { publicContract: true }
  );
  return Object.freeze({
    ...publicRecord,
    principalId: run.principalId,
    browserSessionId: run.browserSessionId,
    browserSessionPolicy: "same-browser-session",
  });
}

function ownedArtifact(artifact) {
  const publicArtifact = sanitizeIntegrationArtifact({
    id: artifact.id,
    title: artifact.title,
    kind: artifact.kind,
    spec: artifact.spec,
  });
  return Object.freeze({
    ...publicArtifact,
    principalId: artifact.principalId,
    browserSessionId: artifact.browserSessionId,
    browserSessionPolicy: "same-browser-session",
    threadId: artifact.threadId,
    runId: artifact.runId,
  });
}

function validateMessage(message, thread, runsById, previousDigest, index) {
  const item = exactState(
    message,
    ["id", "role", "content", "runId", "createdAt", "attachments", "digest"],
    ["id", "role", "content", "runId", "createdAt", "digest"],
    `state thread message[${index}]`
  );
  if (typeof item.id !== "string" || !/^msg_[A-Za-z0-9_-]{16,96}$/u.test(item.id)) corrupt();
  if (item.role !== "user" && item.role !== "assistant") corrupt();
  try {
    integrationBoundedText(item.content, `state thread message[${index}].content`, 32_000);
    validateIntegrationRunId(item.runId);
  } catch (error) {
    corrupt(error);
  }
  stateTimestamp(item.createdAt, `state thread message[${index}].createdAt`);
  stateDigest(item.digest, `state thread message[${index}].digest`);
  const run = runsById.get(item.runId);
  if (!run || run.threadId !== thread.id) corrupt();
  validateStateAttachments(
    item.attachments,
    Object.freeze({ principalId: thread.principalId, browserSessionId: thread.browserSessionId }),
    thread.id,
    item.runId,
    item.role,
    `state thread message[${index}].attachments`
  );
  if (item.digest !== messageDigest(thread.id, item, previousDigest)) corrupt();
  return item.digest;
}

function validateThreadCompaction(thread, runsById) {
  const compaction = thread.compaction;
  if (compaction === undefined) {
    if (
      thread.replay.prunedMessageCount !== 0 ||
      thread.replay.anchorDigest !== ZERO_DIGEST ||
      thread.authority.lastCompaction !== null
    ) {
      corrupt();
    }
    return;
  }
  exactState(
    compaction,
    [
      "schemaVersion",
      "anchorDigest",
      "totalCompactedMessages",
      "compactedThroughRunId",
      "compactedRunIds",
      "lineageDigest",
      "messageProofs",
      "groundedSearchProofs",
      "memory",
      "activeImage",
      "transition",
      "lastCompaction",
      "digest",
    ],
    [
      "schemaVersion",
      "anchorDigest",
      "totalCompactedMessages",
      "compactedThroughRunId",
      "compactedRunIds",
      "lineageDigest",
      "messageProofs",
      "groundedSearchProofs",
      "memory",
      "activeImage",
      "transition",
      "lastCompaction",
      "digest",
    ],
    "state thread compaction"
  );
  if (compaction.schemaVersion !== INTEGRATION_ANALYSIS_THREAD_COMPACTION_SCHEMA_VERSION) corrupt();
  try {
    integrationBoundedInteger(compaction.totalCompactedMessages, "compacted message count", {
      minimum: 1,
      maximum: 1_000_000,
    });
    validateIntegrationRunId(compaction.compactedThroughRunId);
    stateDigest(compaction.anchorDigest, "state thread compaction anchor digest");
    stateDigest(compaction.lineageDigest, "state thread compaction lineage digest");
    stateDigest(compaction.digest, "state thread compaction digest");
  } catch (error) {
    corrupt(error);
  }
  if (
    compaction.totalCompactedMessages !== thread.replay.prunedMessageCount ||
    compaction.anchorDigest !== thread.replay.anchorDigest ||
    compaction.anchorDigest === ZERO_DIGEST ||
    thread.authority.lastCompaction === null
  ) {
    corrupt();
  }
  const throughRun = runsById.get(compaction.compactedThroughRunId);
  if (!throughRun || throughRun.threadId !== thread.id || !TERMINAL_RUN_STATUSES.has(throughRun.status)) corrupt();
  if (
    !Array.isArray(compaction.compactedRunIds) ||
    compaction.compactedRunIds.length < 1 ||
    compaction.compactedRunIds.length > INTEGRATION_ANALYSIS_SESSION_LIMITS.maximumRunsPerScope ||
    compaction.compactedRunIds.at(-1) !== compaction.compactedThroughRunId ||
    new Set(compaction.compactedRunIds).size !== compaction.compactedRunIds.length
  ) {
    corrupt();
  }
  for (const runId of compaction.compactedRunIds) {
    try {
      validateIntegrationRunId(runId);
    } catch (error) {
      corrupt(error);
    }
    const run = runsById.get(runId);
    if (!run || run.threadId !== thread.id || !TERMINAL_RUN_STATUSES.has(run.status)) corrupt();
  }
  if (
    !Array.isArray(compaction.messageProofs) ||
    compaction.messageProofs.length !== compaction.totalCompactedMessages
  ) {
    corrupt();
  }
  const messageProofsById = new Map();
  let expectedPreviousDigest = ZERO_DIGEST;
  let proofIndex = 0;
  for (const runId of compaction.compactedRunIds) {
    const run = runsById.get(runId);
    const expectedRoles = run.status === "completed" ? ["user", "assistant"] : ["user"];
    for (const role of expectedRoles) {
      if (proofIndex >= compaction.messageProofs.length) corrupt();
      const proof = exactState(
        compaction.messageProofs[proofIndex],
        [
          "id",
          "role",
          "runId",
          "previousDigest",
          "digest",
          "contentDigest",
          "attachmentsDigest",
        ],
        [
          "id",
          "role",
          "runId",
          "previousDigest",
          "digest",
          "contentDigest",
          "attachmentsDigest",
        ],
        `state thread compaction message proof[${proofIndex}]`
      );
      if (
        typeof proof.id !== "string" ||
        !/^msg_[A-Za-z0-9_-]{16,96}$/u.test(proof.id) ||
        proof.role !== role ||
        proof.runId !== run.id ||
        proof.previousDigest !== expectedPreviousDigest ||
        (role === "user" && proof.id !== run.inputMessageId) ||
        (role === "user" && proof.digest !== run.authority.contextDigest) ||
        messageProofsById.has(proof.id)
      ) {
        corrupt();
      }
      try {
        stateDigest(proof.previousDigest, "state thread compaction message previous digest");
        stateDigest(proof.digest, "state thread compaction message digest");
        stateDigest(proof.contentDigest, "state thread compaction message content digest");
        stateDigest(proof.attachmentsDigest, "state thread compaction message attachments digest");
      } catch (error) {
        corrupt(error);
      }
      messageProofsById.set(proof.id, proof);
      expectedPreviousDigest = proof.digest;
      proofIndex += 1;
    }
  }
  if (proofIndex !== compaction.messageProofs.length || expectedPreviousDigest !== compaction.anchorDigest) {
    corrupt();
  }
  const transition = exactState(
    compaction.transition,
    ["previousCompactionDigest", "previousAnchorDigest", "prunedMessagesDigest"],
    ["previousCompactionDigest", "previousAnchorDigest", "prunedMessagesDigest"],
    "state thread compaction transition"
  );
  try {
    stateDigest(transition.previousCompactionDigest, "state thread compaction previous state digest");
    stateDigest(transition.previousAnchorDigest, "state thread compaction previous anchor digest");
    stateDigest(transition.prunedMessagesDigest, "state thread compaction pruned messages digest");
  } catch (error) {
    corrupt(error);
  }
  const lastCompaction = exactState(
    compaction.lastCompaction,
    ["compactedMessages", "tokensBefore", "tokensAfter", "digest"],
    ["compactedMessages", "tokensBefore", "tokensAfter", "digest"],
    "state thread private last compaction"
  );
  try {
    integrationBoundedInteger(lastCompaction.compactedMessages, "state thread compacted messages", {
      minimum: 1,
      maximum: 1_000_000,
    });
    integrationBoundedInteger(lastCompaction.tokensBefore, "state thread compaction tokens before", {
      maximum: 10_000_000,
    });
    integrationBoundedInteger(lastCompaction.tokensAfter, "state thread compaction tokens after", {
      maximum: 10_000_000,
    });
    stateDigest(lastCompaction.digest, "state thread private last compaction digest");
  } catch (error) {
    corrupt(error);
  }
  if (
    !Array.isArray(compaction.groundedSearchProofs) ||
    compaction.groundedSearchProofs.length > INTEGRATION_ANALYSIS_SESSION_LIMITS.maximumRunsPerScope
  ) {
    corrupt();
  }
  const groundedSearchProofRunIds = new Set();
  for (let index = 0; index < compaction.groundedSearchProofs.length; index += 1) {
    const proof = exactState(
      compaction.groundedSearchProofs[index],
      [
        "runId",
        "inputMessageId",
        "inputMessageDigest",
        "promptDigest",
        "query",
        "mode",
        "queryPlanDigest",
        "domainConstraintDigest",
        "authorityDigest",
      ],
      [
        "runId",
        "inputMessageId",
        "inputMessageDigest",
        "promptDigest",
        "query",
        "mode",
        "queryPlanDigest",
        "domainConstraintDigest",
        "authorityDigest",
      ],
      `state thread compaction grounded search proof[${index}]`
    );
    try {
      validateIntegrationRunId(proof.runId);
      stateDigest(proof.inputMessageDigest, "state thread compaction grounded search input digest");
      stateDigest(proof.promptDigest, "state thread compaction grounded search prompt digest");
      integrationBoundedText(proof.query, "state thread compaction grounded search query", 2_000);
      stateDigest(proof.queryPlanDigest, "state thread compaction grounded search query-plan digest");
      if (proof.domainConstraintDigest !== null) {
        stateDigest(proof.domainConstraintDigest, "state thread compaction grounded search domain digest");
      }
      stateDigest(proof.authorityDigest, "state thread compaction grounded search authority digest");
    } catch (error) {
      corrupt(error);
    }
    const run = runsById.get(proof.runId);
    const inputProof = messageProofsById.get(proof.inputMessageId);
    if (
      !run ||
      run.threadId !== thread.id ||
      run.search === undefined ||
      proof.inputMessageId !== run.inputMessageId ||
      !inputProof ||
      inputProof.role !== "user" ||
      inputProof.runId !== run.id ||
      inputProof.digest !== proof.inputMessageDigest ||
      inputProof.contentDigest !== proof.promptDigest ||
      proof.mode !== run.search.mode ||
      groundedSearchProofRunIds.has(run.id)
    ) {
      corrupt();
    }
    try {
      const expectedAuthority = createIntegrationGroundedSearchArtifactAuthority({
        query: proof.query,
        mode: proof.mode,
        queryPlanDigest: proof.queryPlanDigest,
        domainConstraintDigest: proof.domainConstraintDigest,
      });
      if (proof.authorityDigest !== contractDigest(expectedAuthority)) corrupt();
    } catch (error) {
      corrupt(error);
    }
    groundedSearchProofRunIds.add(run.id);
  }
  if (
    !Array.isArray(compaction.memory) ||
    compaction.memory.length < 1 ||
    compaction.memory.length > INTEGRATION_ANALYSIS_SESSION_LIMITS.maximumCompactedMemoryMessages
  ) {
    corrupt();
  }
  let memoryBytes = 0;
  for (let index = 0; index < compaction.memory.length; index += 1) {
    const message = exactState(
      compaction.memory[index],
      ["role", "content", "runId"],
      ["role", "content", "runId"],
      `state thread compaction memory[${index}]`
    );
    if (message.role !== "user" && message.role !== "assistant") corrupt();
    try {
      integrationBoundedText(
        message.content,
        `state thread compaction memory[${index}].content`,
        INTEGRATION_ANALYSIS_SESSION_LIMITS.maximumCompactedMemoryMessageBytes
      );
      validateIntegrationRunId(message.runId);
    } catch (error) {
      corrupt(error);
    }
    const run = runsById.get(message.runId);
    if (!run || run.threadId !== thread.id) corrupt();
    memoryBytes += byteLength(message.content);
  }
  if (memoryBytes > INTEGRATION_ANALYSIS_SESSION_LIMITS.maximumCompactedMemoryBytes) corrupt();
  if (compaction.activeImage !== null) {
    const activeImage = exactState(
      compaction.activeImage,
      ["runId", "attachments"],
      ["runId", "attachments"],
      "state thread compaction active image"
    );
    try {
      validateIntegrationRunId(activeImage.runId);
    } catch (error) {
      corrupt(error);
    }
    const run = runsById.get(activeImage.runId);
    if (!run || run.threadId !== thread.id) corrupt();
    validateStateAttachments(
      activeImage.attachments,
      Object.freeze({ principalId: thread.principalId, browserSessionId: thread.browserSessionId }),
      thread.id,
      activeImage.runId,
      "user",
      "state thread compaction active image attachments"
    );
    if (activeImage.attachments.length < 1) corrupt();
  }
  if (
    canonicalJson(compaction.lastCompaction) !== canonicalJson(thread.authority.lastCompaction) ||
    lastCompaction.compactedMessages > compaction.totalCompactedMessages ||
    lastCompaction.tokensAfter > lastCompaction.tokensBefore ||
    compaction.lineageDigest !== compactedRunLineageDigest(
      { runs: [...runsById.values()] },
      thread.id,
      compaction.compactedRunIds
    ) ||
    lastCompaction.digest !== lastThreadCompactionDigest(thread.id, compaction) ||
    compaction.digest !== threadCompactionStateDigest(thread.id, compaction)
  ) {
    corrupt();
  }
}

function validateThread(thread, scope, runsById) {
  exactState(
    thread,
    [
      "id",
      "principalId",
      "browserSessionId",
      "browserSessionPolicy",
      "title",
      "status",
      "revision",
      "createdAt",
      "updatedAt",
      "lastRunId",
      "authority",
      "replay",
      "messages",
      "activeImageContext",
      "compaction",
    ],
    [
      "id",
      "principalId",
      "browserSessionId",
      "browserSessionPolicy",
      "title",
      "status",
      "revision",
      "createdAt",
      "updatedAt",
      "lastRunId",
      "authority",
      "replay",
      "messages",
    ],
    "state thread"
  );
  if (
    thread.principalId !== scope.principalId ||
    thread.browserSessionId !== scope.browserSessionId ||
    thread.browserSessionPolicy !== "same-browser-session"
  ) {
    corrupt();
  }
  if (thread.activeImageContext !== undefined && typeof thread.activeImageContext !== "boolean") corrupt();
  try {
    validateIntegrationThreadId(thread.id);
    sanitizePublicIntegrationThread(
      {
        id: thread.id,
        title: thread.title,
        status: thread.status,
        revision: thread.revision,
        createdAt: thread.createdAt,
        updatedAt: thread.updatedAt,
        lastRunId: thread.lastRunId,
        authority: thread.authority,
        replay: thread.replay,
        messages: thread.messages.map(publicMessageRecord),
      },
      { publicContract: true }
    );
  } catch (error) {
    corrupt(error);
  }
  if (thread.messages.length > INTEGRATION_ANALYSIS_SESSION_LIMITS.maximumMessagesPerThread) corrupt();
  let previousDigest = thread.replay.anchorDigest;
  const messageIds = new Set();
  for (let index = 0; index < thread.messages.length; index += 1) {
    const message = thread.messages[index];
    if (messageIds.has(message.id)) corrupt();
    messageIds.add(message.id);
    previousDigest = validateMessage(message, thread, runsById, previousDigest, index);
  }
  if (thread.authority.contextDigest !== previousDigest) corrupt();
  if (thread.authority.runtimeRevision !== thread.revision || thread.authority.mapped !== true) corrupt();
  validateThreadCompaction(thread, runsById);
  if (thread.lastRunId !== null) {
    const run = runsById.get(thread.lastRunId);
    if (!run || run.threadId !== thread.id) corrupt();
  }
}

function validateRun(run, scope, threadIds, state) {
  exactState(
    run,
    [
      "id",
      "threadId",
      "previousRunId",
      "lineagePreviousRunId",
      "principalId",
      "browserSessionId",
      "browserSessionPolicy",
      "status",
      "schedulingState",
      "createdAt",
      "startedAt",
      "completedAt",
      "cancelRequestedAt",
      "output",
      "error",
      "authority",
      "inputMessageId",
      "search",
      "searchInference",
      "searchQueryFragments",
      "inference",
      "documentCompileIntent",
      "filePublishIntent",
      "paperAcquisitionIntent",
      "paperPlannerCheckpoint",
      "events",
    ],
    [
      "id",
      "threadId",
      "previousRunId",
      "lineagePreviousRunId",
      "principalId",
      "browserSessionId",
      "browserSessionPolicy",
      "status",
      "schedulingState",
      "createdAt",
      "startedAt",
      "completedAt",
      "cancelRequestedAt",
      "output",
      "error",
      "authority",
      "inputMessageId",
      "events",
    ],
    "state run"
  );
  if (
    run.principalId !== scope.principalId ||
    run.browserSessionId !== scope.browserSessionId ||
    run.browserSessionPolicy !== "same-browser-session" ||
    !threadIds.has(run.threadId)
  ) {
    corrupt();
  }
  if (!RUN_SCHEDULING_STATES.has(run.schedulingState)) corrupt();
  if (run.searchInference !== undefined && run.searchInference !== false) corrupt();
  if (run.searchQueryFragments !== undefined) {
    try {
      if (run.search === undefined) corrupt();
      const thread = state.threads.find((item) => item.id === run.threadId);
      const message = thread?.messages.find((item) => item.id === run.inputMessageId);
      if (!message) corrupt();
      validateIntegrationSearchQueryFragments(message.content, run.searchQueryFragments);
    } catch (error) { corrupt(error); }
  }
  if (run.inference !== undefined) {
    try {
      if (canonicalJson(validateIntegrationInference(run.inference)) !== canonicalJson(run.inference)
          || run.search !== undefined || run.searchInference !== false) corrupt();
    } catch (error) { corrupt(error); }
  }
  if (run.search !== undefined) {
    try {
      const normalizedSearch = validateIntegrationSearch(run.search);
      if (canonicalJson(normalizedSearch) !== canonicalJson(run.search)) corrupt();
    } catch (error) {
      corrupt(error);
    }
  }
  if (run.documentCompileIntent !== undefined) {
    try {
      const intent = exactState(
        run.documentCompileIntent,
        [
          "schemaVersion",
          "issuanceId",
          "requestId",
          "compileAuthorityEpoch",
          "compileAuthorityTokenDigest",
          "contentDigest",
          "operationDigest",
          "sourceSha256",
          "requirementsDigest",
          "createdAt",
        ],
        [
          "schemaVersion",
          "issuanceId",
          "requestId",
          "compileAuthorityEpoch",
          "compileAuthorityTokenDigest",
          "contentDigest",
          "operationDigest",
          "sourceSha256",
          "requirementsDigest",
          "createdAt",
        ],
        "document compile intent"
      );
      if (intent.schemaVersion !== DOCUMENT_COMPILE_INTENT_SCHEMA_VERSION) corrupt();
      if (
        !/^iss_[a-f0-9]{16}_[a-f0-9]{64}$/u.test(intent.issuanceId) ||
        !Number.isSafeInteger(intent.compileAuthorityEpoch) ||
        intent.compileAuthorityEpoch < 1 ||
        Number.parseInt(intent.issuanceId.slice(4, 20), 16) !== intent.compileAuthorityEpoch
      ) {
        corrupt();
      }
      const issued =
        intent.requestId !== null ||
        intent.compileAuthorityTokenDigest !== null ||
        intent.operationDigest !== null;
      if (issued) {
        if (
          !/^cmp_[a-f0-9]{64}$/u.test(intent.requestId) ||
          !/^[a-f0-9]{64}$/u.test(intent.compileAuthorityTokenDigest)
        ) {
          corrupt();
        }
        stateDigest(intent.operationDigest, "document compile intent operationDigest");
      } else if (
        intent.requestId !== null ||
        intent.compileAuthorityTokenDigest !== null ||
        intent.operationDigest !== null
      ) {
        corrupt();
      }
      stateDigest(intent.contentDigest, "document compile intent contentDigest");
      stateDigest(intent.sourceSha256, "document compile intent sourceSha256");
      stateDigest(intent.requirementsDigest, "document compile intent requirementsDigest");
      stateTimestamp(intent.createdAt, "document compile intent createdAt");
    } catch (error) {
      corrupt(error);
    }
  }
  if (run.filePublishIntent !== undefined) {
    try {
      const intent = exactState(
        run.filePublishIntent,
        [
          "schemaVersion", "issuanceId", "requestId", "authorityEpoch", "authorityTokenDigest",
          "contentDigest", "operationDigest", "filesDigest", "createdAt",
        ],
        [
          "schemaVersion", "issuanceId", "requestId", "authorityEpoch", "authorityTokenDigest",
          "contentDigest", "operationDigest", "filesDigest", "createdAt",
        ],
        "file publish intent"
      );
      if (
        intent.schemaVersion !== FILE_PUBLISH_INTENT_SCHEMA_VERSION ||
        !FILE_WORKER_PATTERNS.issuanceId.test(intent.issuanceId) ||
        !Number.isSafeInteger(intent.authorityEpoch) || intent.authorityEpoch < 1
      ) corrupt();
      const issued = intent.requestId !== null || intent.authorityTokenDigest !== null || intent.operationDigest !== null;
      if (issued) {
        if (!FILE_WORKER_PATTERNS.requestId.test(intent.requestId)) corrupt();
        stateDigest(intent.authorityTokenDigest, "file publish authority token digest");
        stateDigest(intent.operationDigest, "file publish operation digest");
      } else if (intent.requestId !== null || intent.authorityTokenDigest !== null || intent.operationDigest !== null) {
        corrupt();
      }
      stateDigest(intent.contentDigest, "file publish content digest");
      stateDigest(intent.filesDigest, "file publish files digest");
      stateTimestamp(intent.createdAt, "file publish intent createdAt");
    } catch (error) {
      corrupt(error);
    }
  }
  if (run.paperAcquisitionIntent !== undefined) {
    try {
      if (run.inference !== undefined) corrupt();
      const selection = resolvePaperSelection(state, run, {
        schemaVersion: PAPER_ACQUISITION_SCHEMA.select,
        sourceArtifactId: run.paperAcquisitionIntent.selection.sourceArtifactId,
        sourceIndex: run.paperAcquisitionIntent.selection.sourceIndex,
      });
      validatePaperAcquisitionIntent(run.paperAcquisitionIntent, selection, scopeWithRun(scope, run.threadId, run.id));
    } catch (error) { corrupt(error); }
  }
  if (run.paperPlannerCheckpoint !== undefined) {
    try {
      const checkpoint = validatePaperCheckpoint(run.paperPlannerCheckpoint);
      const selection = resolvePaperSelection(state, run, checkpoint.selection);
      if (!run.paperAcquisitionIntent || canonicalJson(selection) !== canonicalJson(run.paperAcquisitionIntent.selection)) corrupt();
      const currentSource = state.artifacts.find(artifact => artifact.id === checkpoint.currentSourceId &&
        artifact.kind === "sources" && artifact.runId === run.id);
      if (checkpoint.currentSourceId !== null && !currentSource) corrupt();
      if ((run.search !== undefined) !== (checkpoint.currentSourceId !== null)) corrupt();
      if (checkpoint.report !== null && checkpoint.currentSourceId === null) corrupt();
      if (checkpoint.report !== null && publicText(checkpoint.report, "paper checkpoint report") !== checkpoint.report) corrupt();
      if (checkpoint.completionText !== null && conversationText(checkpoint.completionText, "paper checkpoint completion") !== checkpoint.completionText) corrupt();
    } catch (error) { corrupt(error); }
  }
  if (typeof run.inputMessageId !== "string" || !/^msg_[A-Za-z0-9_-]{16,96}$/u.test(run.inputMessageId)) corrupt();
  if (!Array.isArray(run.events) || run.events.length < 1 || run.events.length > INTEGRATION_ANALYSIS_SESSION_LIMITS.maximumEventsPerRun) corrupt();
  try {
    validateIntegrationRunId(run.id);
    validateIntegrationThreadId(run.threadId);
    if (run.previousRunId !== null) validateIntegrationRunId(run.previousRunId);
    if (run.lineagePreviousRunId !== null) validateIntegrationRunId(run.lineagePreviousRunId);
    sanitizePublicIntegrationRun(
      {
        id: run.id,
        threadId: run.threadId,
        previousRunId: run.previousRunId,
        status: run.status,
        createdAt: run.createdAt,
        startedAt: run.startedAt,
        completedAt: run.completedAt,
        cancelRequestedAt: run.cancelRequestedAt,
        output: run.output,
        error: run.error,
        authority: run.authority,
        eventCursor: runCursor(run),
      },
      { publicContract: true }
    );
  } catch (error) {
    corrupt(error);
  }
  if (
    run.authority.snapshotHash !== contractDigest({
      schemaVersion: INTEGRATION_ANALYSIS_SESSION_SCHEMA_VERSION,
      threadId: run.threadId,
      runId: run.id,
      contextDigest: run.authority.contextDigest,
      ...(run.search === undefined ? {} : { search: run.search }),
      ...(run.searchInference === false ? { searchInference: false } : {}),
      ...(run.inference === undefined ? {} : { inference: run.inference }),
    })
  ) {
    corrupt();
  }
  let previousHash = ZERO_DIGEST;
  let terminalIndex = -1;
  const eventIds = new Set();
  for (let index = 0; index < run.events.length; index += 1) {
    let event;
    try {
      event = validatePublicIntegrationEvent(run.events[index]);
    } catch (error) {
      corrupt(error);
    }
    if (
      event.threadId !== run.threadId ||
      event.runId !== run.id ||
      event.seq !== index + 1 ||
      event.previousHash !== previousHash ||
      eventIds.has(event.id)
    ) {
      corrupt();
    }
    if (TERMINAL_EVENT_TYPES.has(event.type)) {
      if (terminalIndex !== -1 || index !== run.events.length - 1) corrupt();
      terminalIndex = index;
    }
    eventIds.add(event.id);
    previousHash = event.hash;
  }
  if (run.events[0].type !== "run.status" || run.events[0].payload.status !== "starting") corrupt();
  const declaredRunning = run.events.some(
    (event) => event.type === "run.status" && event.payload.status === "running"
  );
  if ((run.status === "running" || run.status === "completed") && (!declaredRunning || run.startedAt === null)) corrupt();
  if (run.status === "starting" && (declaredRunning || run.startedAt !== null)) corrupt();
  const queuedPaperRecovery = run.schedulingState === "queued" && run.paperPlannerCheckpoint !== undefined &&
    !run.paperPlannerCheckpoint.continuationStarted &&
    run.paperPlannerCheckpoint.completionText === null && run.cancelRequestedAt === null;
  if (
    (run.status === "starting" && !new Set(["starting", "queued"]).has(run.schedulingState)) ||
    (run.status === "running" && run.schedulingState !== "running" && !queuedPaperRecovery) ||
    (TERMINAL_RUN_STATUSES.has(run.status) && run.schedulingState !== "terminal")
  ) {
    corrupt();
  }
  const expectedTerminal = {
    completed: "run.completed",
    failed: "run.failed",
    cancelled: "run.cancelled",
  }[run.status];
  const terminalType = terminalIndex === -1 ? "" : run.events[terminalIndex].type;
  if (TERMINAL_RUN_STATUSES.has(run.status)) {
    if (terminalType !== expectedTerminal || run.completedAt === null) corrupt();
  } else if (terminalIndex !== -1 || run.completedAt !== null) {
    corrupt();
  }
  if (run.status === "failed" && run.error === null) corrupt();
  if (run.status === "completed" && run.error !== null) corrupt();
  if (run.status === "cancelled" && run.cancelRequestedAt === null) corrupt();
  const outputCompletedEvents = run.events.filter((event) => event.type === "output.completed");
  const emittedOutput = run.events
    .filter((event) => event.type === "output.delta")
    .map((event) => event.payload.text)
    .join("");
  if (run.status === "completed") {
    if (outputCompletedEvents.length !== 1 || emittedOutput !== run.output) corrupt();
  } else if (outputCompletedEvents.length !== 0 || emittedOutput !== "" || run.output !== "") {
    corrupt();
  }
}

function validateArtifact(artifact, scope, runsById, state) {
  exactState(
    artifact,
    [
      "id",
      "title",
      "kind",
      "spec",
      "principalId",
      "browserSessionId",
      "browserSessionPolicy",
      "threadId",
      "runId",
      "createdAt",
      "workerRef",
      "compileReceiptDigest",
      "workerProfile",
      "bundleIndex",
      "paperReceipt",
      "documentRole",
      "companionSha256",
      "groundedSearchSourceArtifactId",
      "groundedSearchAuthority",
    ],
    [
      "id",
      "title",
      "kind",
      "spec",
      "principalId",
      "browserSessionId",
      "browserSessionPolicy",
      "threadId",
      "runId",
      "createdAt",
    ],
    "state artifact"
  );
  if (
    artifact.principalId !== scope.principalId ||
    artifact.browserSessionId !== scope.browserSessionId ||
    artifact.browserSessionPolicy !== "same-browser-session"
  ) {
    corrupt();
  }
  const run = runsById.get(artifact.runId);
  if (!run || run.threadId !== artifact.threadId) corrupt();
  stateTimestamp(artifact.createdAt, "state artifact createdAt");
  try {
    validateIntegrationArtifactId(artifact.id);
    sanitizeIntegrationArtifact({ id: artifact.id, title: artifact.title, kind: artifact.kind, spec: artifact.spec });
  } catch (error) {
    corrupt(error);
  }
  if (artifact.kind === "file") {
    try {
      stateDigest(artifact.compileReceiptDigest, "state artifact compileReceiptDigest");
      if (isFileWorkerArtifact(artifact)) {
        if (!FILE_WORKER_PATTERNS.objectRef.test(artifact.workerRef)) corrupt();
        integrationBoundedInteger(artifact.bundleIndex, "state artifact bundleIndex", {
          maximum: FILE_WORKER_LIMITS.maximumFiles - 1,
        });
        if (artifact.documentRole !== undefined || artifact.companionSha256 !== undefined) corrupt();
        if (artifact.workerProfile === "acquired-paper-v1") {
          const receipt = validateAcquiredPaperReceipt(artifact.paperReceipt);
          const digests = fileWorkerScopeDigests(scopeWithRun(scope, artifact.threadId, artifact.runId));
          if (artifact.bundleIndex !== 0 || artifact.spec.mime !== "application/pdf" ||
              !paperReceiptMatchesIntent(receipt, run.paperAcquisitionIntent) ||
              canonicalJson({ index: 0, filename: artifact.spec.filename, mime: artifact.spec.mime,
                bytes: artifact.spec.bytes, sha256: artifact.spec.sha256 }) !==
                canonicalJson(run.paperAcquisitionIntent.issue.files[0]) ||
              receipt.digest !== artifact.compileReceiptDigest || receipt.totalBytes !== artifact.spec.bytes ||
              Object.keys(digests).some(key => receipt[key] !== digests[key]) ||
              receipt.artifactsDigest !== acquiredPaperArtifactsDigest([{
                ref: artifact.workerRef, index: 0, filename: artifact.spec.filename,
                mime: artifact.spec.mime, bytes: artifact.spec.bytes, sha256: artifact.spec.sha256,
              }])) corrupt();
        } else if (artifact.paperReceipt !== undefined) corrupt();
      } else {
        if (artifact.workerProfile !== undefined || artifact.bundleIndex !== undefined || artifact.paperReceipt !== undefined) corrupt();
        validateIntegrationDocumentWorkerRef(artifact.workerRef);
        stateDigest(artifact.companionSha256, "state artifact companionSha256");
        if (artifact.documentRole !== "source" && artifact.documentRole !== "pdf") corrupt();
        if (
          (artifact.documentRole === "source" && artifact.spec.mime === "application/pdf") ||
          (artifact.documentRole === "pdf" && artifact.spec.mime !== "application/pdf")
        ) {
          corrupt();
        }
      }
    } catch (error) {
      corrupt(error);
    }
  } else if (
    artifact.workerRef !== undefined ||
    artifact.compileReceiptDigest !== undefined ||
    artifact.workerProfile !== undefined ||
    artifact.bundleIndex !== undefined ||
    artifact.paperReceipt !== undefined ||
    artifact.documentRole !== undefined ||
    artifact.companionSha256 !== undefined
  ) {
    corrupt();
  }
  if (artifact.kind === "sources") {
    try {
      validateIntegrationArtifactId(artifact.groundedSearchSourceArtifactId);
      const authority = validateIntegrationGroundedSearchArtifactAuthority(artifact.groundedSearchAuthority);
      if (
        integrationGroundedSearchBoundArtifactId(artifact.spec, authority) !==
          artifact.groundedSearchSourceArtifactId ||
        `art_${contractDigest({
          schemaVersion: INTEGRATION_ANALYSIS_SESSION_SCHEMA_VERSION,
          principalId: scope.principalId,
          browserSessionId: scope.browserSessionId,
          threadId: artifact.threadId,
          runId: artifact.runId,
          source: sanitizeIntegrationArtifact({
            id: artifact.groundedSearchSourceArtifactId,
            title: artifact.title,
            kind: artifact.kind,
            spec: artifact.spec,
          }),
        })}` !== artifact.id
      ) {
        corrupt();
      }
      const thread = state.threads.find((candidate) => candidate.id === run.threadId);
      const inputMessage = thread?.messages.find((candidate) => candidate.id === run.inputMessageId);
      if (!thread || run.search === undefined) corrupt();
      if (inputMessage) {
        const domainConstraint = deriveIntegrationGroundedSearchDomainConstraint(inputMessage.content);
        const queryPlan = planIntegrationGroundedSearchQuery(inputMessage.content, run.search.mode, domainConstraint, run.searchQueryFragments);
        const expectedAuthority = createIntegrationGroundedSearchArtifactAuthority({
          query: queryPlan.query,
          mode: run.search.mode,
          queryPlanDigest: queryPlan.digest,
          domainConstraintDigest: domainConstraint?.digest ?? null,
        });
        if (canonicalJson(expectedAuthority) !== canonicalJson(authority)) corrupt();
      } else {
        const proof = thread.compaction?.groundedSearchProofs.find(
          (candidate) => candidate.runId === run.id
        );
        if (!proof || proof.authorityDigest !== contractDigest(authority)) corrupt();
      }
    } catch (error) {
      corrupt(error);
    }
  } else if (
    artifact.groundedSearchSourceArtifactId !== undefined ||
    artifact.groundedSearchAuthority !== undefined
  ) {
    corrupt();
  }
}

function validateMutationReceipt(receipt, scope) {
  exactState(
    receipt,
    [
      "schemaVersion",
      "id",
      "pathname",
      "requestHash",
      "idempotencyKeyDigest",
      "createdAt",
      "expiresAt",
      "response",
      "digest",
    ],
    [
      "schemaVersion",
      "id",
      "pathname",
      "requestHash",
      "idempotencyKeyDigest",
      "createdAt",
      "expiresAt",
      "response",
      "digest",
    ],
    "analysis mutation receipt"
  );
  if (
    receipt.schemaVersion !== MUTATION_RECEIPT_SCHEMA_VERSION ||
    !integrationRpcPathIsMutation(receipt.pathname)
  ) {
    corrupt();
  }
  stateDigest(receipt.id, "analysis mutation receipt id");
  stateDigest(receipt.requestHash, "analysis mutation receipt requestHash");
  stateDigest(receipt.idempotencyKeyDigest, "analysis mutation receipt idempotencyKeyDigest");
  stateDigest(receipt.digest, "analysis mutation receipt digest");
  const createdAt = stateTimestamp(receipt.createdAt, "analysis mutation receipt createdAt");
  const expiresAt = stateTimestamp(receipt.expiresAt, "analysis mutation receipt expiresAt");
  if (Date.parse(expiresAt) - Date.parse(createdAt) !== INTEGRATION_IDEMPOTENCY_MAX_WINDOW_MS) corrupt();
  if (receipt.id !== mutationReceiptId(scope, receipt.pathname, receipt.idempotencyKeyDigest)) corrupt();
  if (receipt.digest !== mutationReceiptDigest(scope, receipt)) corrupt();
  let response;
  try {
    response = assertPublicIntegrationResponse(receipt.pathname, receipt.response);
  } catch (error) {
    corrupt(error);
  }
  if (
    canonicalJson(response) !== canonicalJson(receipt.response) ||
    Buffer.byteLength(canonicalJson(receipt.response), "utf8") >
      INTEGRATION_ANALYSIS_SESSION_LIMITS.maximumMutationReceiptResponseBytes
  ) {
    corrupt();
  }
}

function previousRunAncestry(state, targetRun) {
  const runsById = new Map(state.runs.map((run) => [run.id, run]));
  const seen = new Set([targetRun.id]);
  const ancestry = [];
  let cursorId = targetRun.lineagePreviousRunId;
  while (cursorId !== null) {
    if (seen.has(cursorId)) corrupt();
    seen.add(cursorId);
    const run = runsById.get(cursorId);
    if (!run || run.threadId !== targetRun.threadId) corrupt();
    ancestry.push(cursorId);
    cursorId = run.lineagePreviousRunId;
  }
  return ancestry;
}

function immediatelyPrecedingCompletedRunId(state, targetRun) {
  for (const runId of previousRunAncestry(state, targetRun)) {
    const run = state.runs.find((candidate) => candidate.id === runId);
    if (run?.status === "completed") return runId;
  }
  return null;
}

function committedPublicArtifactForPriorContext(state, artifact) {
  if (artifact.kind !== "file") return true;
  return state.documentCommitIntents.some((intent) =>
    intent.threadId === artifact.threadId &&
    intent.runId === artifact.runId &&
    intent.receiptDigest === artifact.compileReceiptDigest &&
    intent.status === "committed" &&
    intent.eventsPublished === true &&
    intent.objects.some((object) =>
      object.ref === artifact.workerRef &&
      (isFileWorkerArtifact(artifact)
        ? intent.schemaVersion === FILE_COMMIT_INTENT_SCHEMA_VERSION && object.index === artifact.bundleIndex
        : object.role === artifact.documentRole) &&
      object.sha256 === artifact.spec.sha256 &&
      (intent.schemaVersion === LEGACY_DOCUMENT_COMMIT_INTENT_SCHEMA_VERSION || (
        object.filename === artifact.spec.filename &&
        object.bytes === artifact.spec.bytes
      ))
    )
  );
}

function priorArtifactsForRun(state, targetRun) {
  const priorRunId = immediatelyPrecedingCompletedRunId(state, targetRun);
  if (priorRunId === null) return Object.freeze({ artifacts: Object.freeze([]), messageBytes: 0 });
  const candidates = state.artifacts.filter((artifact) =>
    artifact.threadId === targetRun.threadId &&
    artifact.runId === priorRunId &&
    committedPublicArtifactForPriorContext(state, artifact)
  );
  const newestFirst = [];
  let jsonBytes = 2;
  for (let index = candidates.length - 1; index >= 0; index -= 1) {
    if (newestFirst.length >= INTEGRATION_ANALYSIS_SESSION_LIMITS.maximumPriorArtifacts) break;
    const candidate = candidates[index];
    const artifact = sanitizeIntegrationArtifact({
      id: candidate.id,
      title: candidate.title,
      kind: candidate.kind,
      spec: candidate.spec,
    });
    const artifactBytes = byteLength(canonicalJson(artifact));
    const nextBytes = jsonBytes + artifactBytes + (newestFirst.length === 0 ? 0 : 1);
    if (nextBytes > INTEGRATION_ANALYSIS_SESSION_LIMITS.maximumPriorArtifactJsonBytes) continue;
    newestFirst.push(artifact);
    jsonBytes = nextBytes;
  }
  const artifacts = Object.freeze(newestFirst.reverse());
  const artifactJsonBytes = artifacts.length === 0 ? 0 : byteLength(canonicalJson(artifacts));
  if (artifactJsonBytes > INTEGRATION_ANALYSIS_SESSION_LIMITS.maximumPriorArtifactJsonBytes) corrupt();
  return Object.freeze({
    artifacts,
    messageBytes: integrationAnalysisPriorArtifactMessageBytes(artifacts),
  });
}

function resolvePaperSelection(state, run, proposed) {
  const request = validatePaperSelectionRequest(proposed);
  const prior = new Set(priorArtifactsForRun(state, run).artifacts.map(artifact => artifact.id));
  const source = state.artifacts.find(artifact => artifact.kind === "sources" &&
    artifact.threadId === run.threadId && artifact.principalId === run.principalId &&
    artifact.browserSessionId === run.browserSessionId && artifact.groundedSearchAuthority &&
    (artifact.runId === run.id || prior.has(artifact.id)) &&
    (artifact.id === request.sourceArtifactId ||
      (artifact.runId === run.id && artifact.groundedSearchSourceArtifactId === request.sourceArtifactId)));
  if (!source) fail("ANALYSIS_PAPER_SOURCE_UNAVAILABLE", "Select a paper from this conversation's current search results.", { status: 409 });
  return paperSelectionFromArtifact({ id: source.id, title: source.title, kind: source.kind, spec: source.spec }, request.sourceIndex);
}

function paperAcquisitionSatisfied(state, run) {
  if (run.paperAcquisitionIntent === undefined) return true;
  return state.artifacts.some(artifact => artifact.runId === run.id && artifact.workerProfile === "acquired-paper-v1" &&
    paperReceiptMatchesIntent(artifact.paperReceipt, run.paperAcquisitionIntent) &&
    state.documentCommitIntents.some(intent => intent.runId === run.id &&
      intent.receiptDigest === artifact.compileReceiptDigest && intent.status === "committed" && intent.eventsPublished === true));
}

function paperContinuationSatisfied(run) {
  return run.paperPlannerCheckpoint === undefined || run.paperPlannerCheckpoint.completionText !== null;
}

function latestCommittedDocumentSourceLineage(state, targetRun) {
  for (const sourceRunId of previousRunAncestry(state, targetRun)) {
    const sourceRun = state.runs.find((candidate) => candidate.id === sourceRunId);
    if (!sourceRun || sourceRun.status !== "completed") continue;
    const candidates = state.artifacts.filter((artifact) => {
      if (artifact.kind !== "file" || artifact.runId !== sourceRunId || artifact.documentRole !== "source") {
        return false;
      }
      const intent = state.documentCommitIntents.find((candidate) =>
        candidate.runId === sourceRunId &&
        candidate.receiptDigest === artifact.compileReceiptDigest &&
        candidate.status === "committed" &&
        candidate.eventsPublished === true &&
        candidate.objects.some((object) =>
          object.role === "source" &&
          object.ref === artifact.workerRef &&
          object.sha256 === artifact.spec.sha256 &&
          (candidate.schemaVersion === LEGACY_DOCUMENT_COMMIT_INTENT_SCHEMA_VERSION || (
            object.filename === artifact.spec.filename &&
            object.bytes === artifact.spec.bytes
          ))
        )
      );
      return Boolean(intent);
    });
    if (candidates.length > 1) corrupt();
    if (candidates.length === 0) continue;
    const source = candidates[0];
    return Object.freeze({
      schemaVersion: DOCUMENT_REVISION_LINEAGE_SCHEMA_VERSION,
      sourceRunId,
      workerRef: source.workerRef,
      receiptDigest: source.compileReceiptDigest,
      filename: source.spec.filename,
      sourceBytes: source.spec.bytes,
      sourceSha256: source.spec.sha256,
    });
  }
  return null;
}

function validateDocumentRevisionLineage(lineage, state, targetIntent) {
  if (lineage === null) return;
  exactState(
    lineage,
    ["schemaVersion", "sourceRunId", "workerRef", "receiptDigest", "filename", "sourceBytes", "sourceSha256"],
    ["schemaVersion", "sourceRunId", "workerRef", "receiptDigest", "filename", "sourceBytes", "sourceSha256"],
    "document revision lineage"
  );
  try {
    if (lineage.schemaVersion !== DOCUMENT_REVISION_LINEAGE_SCHEMA_VERSION) corrupt();
    validateIntegrationRunId(lineage.sourceRunId);
    validateIntegrationDocumentWorkerRef(lineage.workerRef);
    stateDigest(lineage.receiptDigest, "document revision lineage receiptDigest");
    stateDigest(lineage.sourceSha256, "document revision lineage sourceSha256");
    integrationBoundedText(lineage.filename, "document revision lineage filename", 200, { minimum: 5 });
    integrationBoundedInteger(lineage.sourceBytes, "document revision lineage sourceBytes", {
      minimum: 1,
      maximum: INTEGRATION_DOCUMENT_WORKER_LIMITS.maximumSourceBytes,
    });
  } catch (error) {
    corrupt(error);
  }
  const targetRun = state.runs.find((candidate) => candidate.id === targetIntent.runId);
  if (!targetRun || lineage.sourceRunId === targetRun.id) corrupt();
  const expected = latestCommittedDocumentSourceLineage(state, targetRun);
  if (!expected || canonicalJson(expected) !== canonicalJson(lineage)) corrupt();
}

function documentWorkerCommitObjects(objects) {
  return Object.freeze(objects.map((object) => Object.freeze({
    ref: object.ref,
    role: object.role,
    sha256: object.sha256,
  })));
}

function fileWorkerCommitObjects(objects) {
  return Object.freeze(objects.map((object) => Object.freeze({
    ref: object.ref,
    index: object.index,
    sha256: object.sha256,
  })));
}

// These two profiles share the same durable file-worker lifecycle, but their
// input limits and provenance remain distinct. Compiled documents use the
// separate paired source/PDF protocol and have no workerProfile field.
function isFileWorkerArtifact(artifact) {
  return artifact.kind === "file" &&
    (artifact.workerProfile === "file-bundle-v1" || artifact.workerProfile === "acquired-paper-v1");
}

function isFileWorkerCommitIntent(intent) {
  return intent.schemaVersion === FILE_COMMIT_INTENT_SCHEMA_VERSION;
}

function isFileWorkerDeletionIntent(intent) {
  return intent.schemaVersion === FILE_DELETION_INTENT_SCHEMA_VERSION;
}

function deletionProfileKey(intent) {
  return `${intent.threadId}:${isFileWorkerDeletionIntent(intent) ? "file" : "document"}`;
}

function validateFileCommitIntent(intent, scope, runsById, artifacts) {
  exactState(
    intent,
    [
      "schemaVersion", "receiptDigest", "threadId", "runId", "status", "createdAt", "updatedAt",
      "objects", "manifestDigest", "workerAckDigest", "committedAt", "eventsPublished",
    ],
    [
      "schemaVersion", "receiptDigest", "threadId", "runId", "status", "createdAt", "updatedAt",
      "objects", "manifestDigest", "workerAckDigest", "committedAt", "eventsPublished",
    ],
    "file commit intent"
  );
  if (
    intent.schemaVersion !== FILE_COMMIT_INTENT_SCHEMA_VERSION ||
    !new Set(["pending", "committed"]).has(intent.status) ||
    !Array.isArray(intent.objects) || intent.objects.length < 1 ||
    intent.objects.length > FILE_WORKER_LIMITS.maximumFiles
  ) corrupt();
  stateDigest(intent.receiptDigest, "file commit receiptDigest");
  stateDigest(intent.manifestDigest, "file commit manifestDigest");
  stateTimestamp(intent.createdAt, "file commit createdAt");
  stateTimestamp(intent.updatedAt, "file commit updatedAt");
  try {
    validateIntegrationThreadId(intent.threadId);
    validateIntegrationRunId(intent.runId);
  } catch (error) {
    corrupt(error);
  }
  const run = runsById.get(intent.runId);
  if (!run || run.threadId !== intent.threadId) corrupt();
  const workerObjects = [];
  let bundleProfile;
  for (let index = 0; index < intent.objects.length; index += 1) {
    const object = exactState(
      intent.objects[index],
      ["ref", "index", "filename", "bytes", "sha256"],
      ["ref", "index", "filename", "bytes", "sha256"],
      "file commit object"
    );
    if (
      object.index !== index || !FILE_WORKER_PATTERNS.objectRef.test(object.ref) ||
      !Number.isSafeInteger(object.bytes) || object.bytes < 1
    ) corrupt();
    stateDigest(object.sha256, "file commit object sha256");
    integrationBoundedText(object.filename, "file commit object filename", 240, { minimum: 3 });
    const artifact = artifacts.find((candidate) => candidate.workerRef === object.ref);
    if (
      !artifact || !isFileWorkerArtifact(artifact) ||
      artifact.runId !== intent.runId || artifact.bundleIndex !== index ||
      artifact.compileReceiptDigest !== intent.receiptDigest || artifact.spec.filename !== object.filename ||
      artifact.spec.bytes !== object.bytes || artifact.spec.sha256 !== object.sha256
    ) corrupt();
    bundleProfile ??= artifact.workerProfile;
    if (artifact.workerProfile !== bundleProfile || object.bytes > (bundleProfile === "acquired-paper-v1"
      ? ACQUIRED_PAPER_MAXIMUM_BYTES : FILE_WORKER_LIMITS.maximumFileBytes) ||
      (bundleProfile === "acquired-paper-v1" && intent.objects.length !== 1)) corrupt();
    workerObjects.push(Object.freeze({ ref: object.ref, index, sha256: object.sha256 }));
  }
  if (intent.manifestDigest !== fileWorkerManifestDigest(workerObjects)) corrupt();
  if (intent.status === "pending") {
    if (intent.workerAckDigest !== null || intent.committedAt !== null || intent.eventsPublished !== false) corrupt();
  } else {
    stateDigest(intent.workerAckDigest, "file commit workerAckDigest");
    stateTimestamp(intent.committedAt, "file commit committedAt");
    if (typeof intent.eventsPublished !== "boolean") corrupt();
  }
}

function validateDocumentCommitIntent(intent, scope, runsById, artifacts) {
  if (intent?.schemaVersion === FILE_COMMIT_INTENT_SCHEMA_VERSION) {
    validateFileCommitIntent(intent, scope, runsById, artifacts);
    return;
  }
  exactState(
    intent,
    [
      "schemaVersion",
      "receiptDigest",
      "threadId",
      "runId",
      "status",
      "createdAt",
      "updatedAt",
      "objects",
      "manifestDigest",
      "workerAckDigest",
      "committedAt",
      "eventsPublished",
      "revisionOf",
    ],
    [
      "schemaVersion",
      "receiptDigest",
      "threadId",
      "runId",
      "status",
      "createdAt",
      "updatedAt",
      "objects",
      "manifestDigest",
      "workerAckDigest",
      "committedAt",
      "eventsPublished",
    ],
    "document commit intent"
  );
  if (
    !new Set([DOCUMENT_COMMIT_INTENT_SCHEMA_VERSION, LEGACY_DOCUMENT_COMMIT_INTENT_SCHEMA_VERSION]).has(
      intent.schemaVersion
    ) ||
    !new Set(["pending", "committed"]).has(intent.status)
  ) {
    corrupt();
  }
  if (
    (intent.schemaVersion === DOCUMENT_COMMIT_INTENT_SCHEMA_VERSION &&
      !Object.prototype.hasOwnProperty.call(intent, "revisionOf")) ||
    (intent.schemaVersion === LEGACY_DOCUMENT_COMMIT_INTENT_SCHEMA_VERSION &&
      Object.prototype.hasOwnProperty.call(intent, "revisionOf")) ||
    (intent.revisionOf !== undefined && intent.revisionOf !== null && typeof intent.revisionOf !== "object")
  ) {
    corrupt();
  }
  stateDigest(intent.receiptDigest, "document commit receiptDigest");
  stateDigest(intent.manifestDigest, "document commit manifestDigest");
  stateTimestamp(intent.createdAt, "document commit createdAt");
  stateTimestamp(intent.updatedAt, "document commit updatedAt");
  try {
    validateIntegrationThreadId(intent.threadId);
    validateIntegrationRunId(intent.runId);
  } catch (error) {
    corrupt(error);
  }
  const run = runsById.get(intent.runId);
  if (!run || run.threadId !== intent.threadId) corrupt();
  if (!Array.isArray(intent.objects) || intent.objects.length !== 2) corrupt();
  const expectedRoles = ["source", "pdf"];
  for (let index = 0; index < intent.objects.length; index += 1) {
    const object = intent.objects[index];
    const objectFields = intent.schemaVersion === DOCUMENT_COMMIT_INTENT_SCHEMA_VERSION
      ? ["ref", "role", "filename", "bytes", "sha256"]
      : ["ref", "role", "sha256"];
    exactState(object, objectFields, objectFields, "document commit object");
    try {
      validateIntegrationDocumentWorkerRef(object.ref);
      stateDigest(object.sha256, "document commit object sha256");
      if (intent.schemaVersion === DOCUMENT_COMMIT_INTENT_SCHEMA_VERSION) {
        integrationBoundedText(object.filename, "document commit object filename", 240, { minimum: 5 });
        integrationBoundedInteger(object.bytes, "document commit object bytes", {
          minimum: 1,
          maximum: object.role === "source"
            ? INTEGRATION_DOCUMENT_WORKER_LIMITS.maximumSourceBytes
            : INTEGRATION_DOCUMENT_WORKER_LIMITS.maximumPdfBytes,
        });
      }
    } catch (error) {
      corrupt(error);
    }
    if (
      object.role !== expectedRoles[index] ||
      (intent.schemaVersion === DOCUMENT_COMMIT_INTENT_SCHEMA_VERSION && (
        object.filename.includes("/") ||
        object.filename.includes("\\") ||
        !new RegExp(`\\.${object.role === "source" ? "tex" : "pdf"}$`, "iu").test(object.filename)
      ))
    ) {
      corrupt();
    }
    const artifact = artifacts.find((candidate) => candidate.workerRef === object.ref);
    if (
      !artifact ||
      artifact.kind !== "file" ||
      artifact.runId !== intent.runId ||
      artifact.documentRole !== object.role ||
      artifact.compileReceiptDigest !== intent.receiptDigest ||
      artifact.spec.sha256 !== object.sha256 ||
      (intent.schemaVersion === DOCUMENT_COMMIT_INTENT_SCHEMA_VERSION && (
        artifact.spec.filename !== object.filename ||
        artifact.spec.bytes !== object.bytes
      ))
    ) {
      corrupt();
    }
  }
  const expectedManifestDigest = contractDigest({
    schemaVersion: intent.schemaVersion === DOCUMENT_COMMIT_INTENT_SCHEMA_VERSION
      ? DOCUMENT_COMMIT_INTENT_MANIFEST_SCHEMA_VERSION
      : "aginti-document-worker-artifact-manifest-v1",
    objects: intent.objects,
  });
  if (intent.manifestDigest !== expectedManifestDigest) corrupt();
  if (intent.status === "pending") {
    if (intent.workerAckDigest !== null || intent.committedAt !== null || intent.eventsPublished !== false) corrupt();
  } else {
    stateDigest(intent.workerAckDigest, "document commit workerAckDigest");
    stateTimestamp(intent.committedAt, "document commit committedAt");
    if (typeof intent.eventsPublished !== "boolean") corrupt();
  }
}

function validateDocumentDeletionIntent(intent, scope, threadIds, runsById, artifacts) {
  exactState(
    intent,
    [
      "schemaVersion",
      "deletionId",
      "reason",
      "runId",
      "threadId",
      "status",
      "createdAt",
      "updatedAt",
      "objects",
      "manifestDigest",
      "workerAckDigest",
      "tombstoneDigest",
      "completedAt",
    ],
    [
      "schemaVersion",
      "deletionId",
      "reason",
      "runId",
      "threadId",
      "status",
      "createdAt",
      "updatedAt",
      "objects",
      "manifestDigest",
      "workerAckDigest",
      "tombstoneDigest",
      "completedAt",
    ],
    "document deletion intent"
  );
  const fileWorkerIntent = intent.schemaVersion === FILE_DELETION_INTENT_SCHEMA_VERSION;
  if (
    !new Set([DOCUMENT_DELETION_INTENT_SCHEMA_VERSION, FILE_DELETION_INTENT_SCHEMA_VERSION]).has(
      intent.schemaVersion
    ) ||
    typeof intent.deletionId !== "string" ||
    !(fileWorkerIntent ? FILE_WORKER_PATTERNS.deletionId : /^del_[a-f0-9]{64}$/u).test(intent.deletionId) ||
    !new Set(["thread-delete", "cancelled-run"]).has(intent.reason) ||
    !threadIds.has(intent.threadId) ||
    !new Set(["pending", "prepared", "committed", "absent"]).has(intent.status) ||
    !Array.isArray(intent.objects) ||
    intent.objects.length < 1 ||
    intent.objects.length > (fileWorkerIntent
      ? FILE_WORKER_LIMITS.maximumDeleteObjects
      : INTEGRATION_ANALYSIS_SESSION_LIMITS.maximumArtifactsPerScope)
  ) {
    corrupt();
  }
  if (
    (intent.reason === "thread-delete" && intent.runId !== null) ||
    (intent.reason === "cancelled-run" && typeof intent.runId !== "string")
  ) {
    corrupt();
  }
  if (intent.runId !== null) {
    try {
      validateIntegrationRunId(intent.runId);
    } catch (error) {
      corrupt(error);
    }
    const cancelledRun = runsById.get(intent.runId);
    if (!cancelledRun || cancelledRun.threadId !== intent.threadId || cancelledRun.status !== "cancelled") corrupt();
  }
  stateTimestamp(intent.createdAt, "document deletion createdAt");
  stateTimestamp(intent.updatedAt, "document deletion updatedAt");
  stateDigest(intent.manifestDigest, "document deletion manifestDigest");
  const seen = new Set();
  for (const object of intent.objects) {
    exactState(object, ["ref", "runId", "receiptDigest"], ["ref", "runId", "receiptDigest"], "document deletion object");
    try {
      if (fileWorkerIntent) {
        if (!FILE_WORKER_PATTERNS.objectRef.test(object.ref)) throw new Error("file worker ref is invalid");
      } else {
        validateIntegrationDocumentWorkerRef(object.ref);
      }
      validateIntegrationRunId(object.runId);
      stateDigest(object.receiptDigest, "document deletion receiptDigest");
    } catch (error) {
      corrupt(error);
    }
    if (seen.has(object.ref)) corrupt();
    seen.add(object.ref);
    const run = runsById.get(object.runId);
    const artifact = artifacts.find((candidate) => candidate.workerRef === object.ref);
    if (
      !run ||
      run.threadId !== intent.threadId ||
      !artifact ||
      artifact.runId !== object.runId ||
      artifact.compileReceiptDigest !== object.receiptDigest ||
      (fileWorkerIntent
        ? !isFileWorkerArtifact(artifact)
        : isFileWorkerArtifact(artifact))
    ) {
      corrupt();
    }
    if (intent.reason === "cancelled-run" && object.runId !== intent.runId) corrupt();
  }
  const sorted = [...intent.objects].sort((left, right) =>
    compareIntegrationDocumentWorkerCodeUnits(left.ref, right.ref) ||
      compareIntegrationDocumentWorkerCodeUnits(left.runId, right.runId)
  );
  if (canonicalJson(sorted) !== canonicalJson(intent.objects)) corrupt();
  const workerScope = {
    principalId: scope.principalId,
    browserSessionId: scope.browserSessionId,
    threadId: intent.threadId,
  };
  const expectedManifestDigest = fileWorkerIntent
    ? fileWorkerDeletionManifestDigest({
        deletionId: intent.deletionId,
        scope: workerScope,
        objects: intent.objects,
      })
    : integrationDocumentWorkerDeletionManifestDigest({
        deletionId: intent.deletionId,
        scope: workerScope,
        objects: intent.objects,
      });
  if (intent.manifestDigest !== expectedManifestDigest) {
    corrupt();
  }
  if (intent.status === "pending") {
    if (intent.workerAckDigest !== null || intent.tombstoneDigest !== null || intent.completedAt !== null) corrupt();
  } else if (intent.status === "prepared") {
    stateDigest(intent.workerAckDigest, "document deletion workerAckDigest");
    if (intent.tombstoneDigest !== null || intent.completedAt !== null) corrupt();
  } else if (intent.status === "committed") {
    stateDigest(intent.workerAckDigest, "document deletion workerAckDigest");
    stateDigest(intent.tombstoneDigest, "document deletion tombstoneDigest");
    stateTimestamp(intent.completedAt, "document deletion completedAt");
  } else {
    if (intent.workerAckDigest !== null || intent.tombstoneDigest !== null) corrupt();
    stateTimestamp(intent.completedAt, "document deletion completedAt");
  }
}

function validateThreadRunMessages(thread, stateRuns) {
  const ordered = stateRuns.filter((run) => run.threadId === thread.id);
  if (ordered.length === 0) {
    if (
      thread.lastRunId !== null ||
      thread.messages.length !== 0 ||
      thread.compaction !== undefined ||
      thread.activeImageContext === true
    ) {
      corrupt();
    }
    return;
  }
  if (thread.lastRunId !== ordered.at(-1).id) corrupt();
  const compactedRunIds = thread.compaction?.compactedRunIds || [];
  if (
    compactedRunIds.length >= ordered.length ||
    compactedRunIds.some((runId, index) => ordered[index]?.id !== runId)
  ) {
    corrupt();
  }
  const compactedRunIdSet = new Set(compactedRunIds);
  let expectedPrunedMessages = 0;
  const expectedRetainedMessages = [];
  for (let index = 0; index < ordered.length; index += 1) {
    const run = ordered[index];
    if (compactedRunIdSet.has(run.id)) {
      if (!TERMINAL_RUN_STATUSES.has(run.status)) corrupt();
      expectedPrunedMessages += 1 + (run.status === "completed" ? 1 : 0);
      continue;
    }
    expectedRetainedMessages.push(Object.freeze({ role: "user", run, id: run.inputMessageId }));
    if (run.status === "completed") {
      expectedRetainedMessages.push(Object.freeze({ role: "assistant", run, id: null }));
    }
  }
  if (
    expectedPrunedMessages !== thread.replay.prunedMessageCount ||
    expectedRetainedMessages.length !== thread.messages.length
  ) {
    corrupt();
  }
  for (let index = 0; index < expectedRetainedMessages.length; index += 1) {
    const expected = expectedRetainedMessages[index];
    const actual = thread.messages[index];
    if (
      actual.runId !== expected.run.id ||
      actual.role !== expected.role ||
      (expected.id !== null && actual.id !== expected.id) ||
      (expected.role === "user" && actual.digest !== expected.run.authority.contextDigest) ||
      (expected.role === "assistant" && actual.content !== expected.run.output)
    ) {
      corrupt();
    }
  }
  if (thread.compaction !== undefined) {
    const groundedSearchProofRunIds = new Set(
      thread.compaction.groundedSearchProofs.map((proof) => proof.runId)
    );
    for (const run of ordered) {
      if (
        compactedRunIdSet.has(run.id) &&
        (run.search !== undefined) !== groundedSearchProofRunIds.has(run.id)
      ) {
        corrupt();
      }
    }
    if ([...groundedSearchProofRunIds].some((runId) => !compactedRunIdSet.has(runId))) corrupt();
    if (thread.compaction.memory.some((message) => !compactedRunIdSet.has(message.runId))) corrupt();
    if (
      thread.compaction.activeImage !== null &&
      !compactedRunIdSet.has(thread.compaction.activeImage.runId)
    ) {
      corrupt();
    }
  }
  if (thread.activeImageContext !== undefined) {
    const head = ordered.at(-1);
    const inputIndex = thread.messages.findIndex((message) => message.id === head.inputMessageId);
    if (inputIndex < 0 || thread.messages[inputIndex].role !== "user") corrupt();
    const inputMessage = thread.messages[inputIndex];
    const lineageRunIds = lineageRunIdsFromState({ runs: stateRuns }, head);
    const retainedSource = (inputMessage.attachments?.length || 0) > 0 || thread.messages
      .slice(0, inputIndex)
      .some(
        (message) =>
          lineageRunIds.has(message.runId) &&
          message.role === "user" &&
          (message.attachments?.length || 0) > 0
      );
    const compactedSource =
      thread.compaction?.activeImage !== null &&
      thread.compaction?.activeImage !== undefined &&
      lineageRunIds.has(thread.compaction.activeImage.runId);
    if (thread.activeImageContext !== (retainedSource || compactedSource)) corrupt();
  }
}

function validateState(state, expectedScope) {
  exactState(
    state,
    [
      "schemaVersion",
      "scope",
      "revision",
      "threads",
      "runs",
      "artifacts",
      "documentCommitIntents",
      "documentDeletionIntents",
      "mutationReceipts",
    ],
    [
      "schemaVersion",
      "scope",
      "revision",
      "threads",
      "runs",
      "artifacts",
      "documentCommitIntents",
      "documentDeletionIntents",
      "mutationReceipts",
    ],
    "analysis state"
  );
  if (state.schemaVersion !== INTEGRATION_ANALYSIS_SESSION_STORAGE_VERSION) corrupt();
  exactState(
    state.scope,
    ["principalId", "browserSessionId", "browserSessionPolicy"],
    ["principalId", "browserSessionId", "browserSessionPolicy"],
    "analysis state scope"
  );
  if (
    state.scope.principalId !== expectedScope.principalId ||
    state.scope.browserSessionId !== expectedScope.browserSessionId ||
    state.scope.browserSessionPolicy !== "same-browser-session"
  ) {
    corrupt();
  }
  try {
    integrationBoundedInteger(state.revision, "analysis state revision", { minimum: 1 });
  } catch (error) {
    corrupt(error);
  }
  if (
    !Array.isArray(state.threads) ||
    !Array.isArray(state.runs) ||
    !Array.isArray(state.artifacts) ||
    !Array.isArray(state.documentCommitIntents) ||
    !Array.isArray(state.documentDeletionIntents) ||
    !Array.isArray(state.mutationReceipts) ||
    state.threads.length > INTEGRATION_ANALYSIS_SESSION_LIMITS.maximumThreadsPerScope ||
    state.runs.length > INTEGRATION_ANALYSIS_SESSION_LIMITS.maximumRunsPerScope ||
    state.artifacts.length > INTEGRATION_ANALYSIS_SESSION_LIMITS.maximumArtifactsPerScope ||
    state.documentCommitIntents.length > INTEGRATION_ANALYSIS_SESSION_LIMITS.maximumArtifactsPerScope / 2 ||
    state.documentDeletionIntents.length > INTEGRATION_ANALYSIS_SESSION_LIMITS.maximumDocumentDeletionIntentsPerScope ||
    state.mutationReceipts.length > INTEGRATION_ANALYSIS_SESSION_LIMITS.maximumMutationReceiptsPerScope
  ) {
    corrupt();
  }
  const threadIds = new Set();
  for (const thread of state.threads) {
    if (threadIds.has(thread.id)) corrupt();
    threadIds.add(thread.id);
  }
  const runsById = new Map();
  for (const run of state.runs) {
    if (runsById.has(run.id)) corrupt();
    runsById.set(run.id, run);
    validateRun(run, expectedScope, threadIds, state);
  }
  for (const run of state.runs) {
    if (run.previousRunId !== null) {
      const previous = runsById.get(run.previousRunId);
      if (
        !previous ||
        previous.threadId !== run.threadId ||
        !TERMINAL_RUN_STATUSES.has(previous.status) ||
        previous.createdAt > run.createdAt
      ) {
        corrupt();
      }
      const seen = new Set([run.id]);
      let cursor = previous;
      while (cursor) {
        if (seen.has(cursor.id)) corrupt();
        seen.add(cursor.id);
        cursor = cursor.previousRunId === null ? null : runsById.get(cursor.previousRunId);
        if (cursor === undefined) corrupt();
      }
    }
    if (run.lineagePreviousRunId !== null) {
      const previous = runsById.get(run.lineagePreviousRunId);
      if (
        !previous ||
        previous.threadId !== run.threadId ||
        !TERMINAL_RUN_STATUSES.has(previous.status) ||
        previous.createdAt > run.createdAt
      ) {
        corrupt();
      }
      const seen = new Set([run.id]);
      let cursor = previous;
      while (cursor) {
        if (seen.has(cursor.id)) corrupt();
        seen.add(cursor.id);
        cursor = cursor.lineagePreviousRunId === null ? null : runsById.get(cursor.lineagePreviousRunId);
        if (cursor === undefined) corrupt();
      }
    }
  }
  for (const thread of state.threads) {
    validateThread(thread, expectedScope, runsById);
    validateThreadRunMessages(thread, state.runs);
  }
  const expectedLineage = inferRunLineage(state);
  if (expectedLineage.size !== state.runs.length) corrupt();
  for (const run of state.runs) {
    if (run.lineagePreviousRunId !== expectedLineage.get(run.id)) corrupt();
  }
  const artifactIds = new Set();
  const artifactWorkerRefs = new Set();
  const artifactCounts = new Map();
  for (const artifact of state.artifacts) {
    if (artifactIds.has(artifact.id)) corrupt();
    artifactIds.add(artifact.id);
    validateArtifact(artifact, expectedScope, runsById, state);
    if (artifact.kind === "file") {
      if (artifactWorkerRefs.has(artifact.workerRef)) corrupt();
      artifactWorkerRefs.add(artifact.workerRef);
    }
    artifactCounts.set(artifact.runId, (artifactCounts.get(artifact.runId) || 0) + 1);
    if (artifactCounts.get(artifact.runId) > INTEGRATION_ANALYSIS_SESSION_LIMITS.maximumArtifactsPerRun) corrupt();
  }
  for (const artifact of state.artifacts.filter(
    (artifact) => artifact.kind === "file" && !isFileWorkerArtifact(artifact)
  )) {
    if (runsById.get(artifact.runId)?.status !== "completed") continue;
    const companion = state.artifacts.find((candidate) =>
      candidate.kind === "file" &&
      candidate.runId === artifact.runId &&
      candidate.compileReceiptDigest === artifact.compileReceiptDigest &&
      candidate.documentRole !== artifact.documentRole
    );
    if (!companion || companion.spec.sha256 !== artifact.companionSha256) corrupt();
  }
  const commitReceipts = new Set();
  for (const intent of state.documentCommitIntents) {
    if (commitReceipts.has(intent.receiptDigest)) corrupt();
    commitReceipts.add(intent.receiptDigest);
    validateDocumentCommitIntent(intent, expectedScope, runsById, state.artifacts);
  }
  for (const intent of state.documentCommitIntents) {
    if (intent.schemaVersion === DOCUMENT_COMMIT_INTENT_SCHEMA_VERSION) {
      validateDocumentRevisionLineage(intent.revisionOf, state, intent);
    }
  }
  for (const artifact of state.artifacts.filter(({ kind }) => kind === "file")) {
    if (!commitReceipts.has(artifact.compileReceiptDigest)) corrupt();
    const intent = state.documentCommitIntents.find(
      (candidate) => candidate.receiptDigest === artifact.compileReceiptDigest
    );
    const run = runsById.get(artifact.runId);
    const createdEvents = run.events.filter(
      (event) => event.type === "artifact.created" && event.payload?.artifact?.id === artifact.id
    );
    if (
      (intent.eventsPublished && createdEvents.length !== 1) ||
      (!intent.eventsPublished && createdEvents.length !== 0) ||
      createdEvents.some((event) => event.payload.receiptDigest !== artifact.compileReceiptDigest)
    ) {
      corrupt();
    }
  }
  const deletionIds = new Set();
  const deletingThreads = new Set();
  const deletionProfiles = new Set();
  for (const intent of state.documentDeletionIntents) {
    const profileKey = deletionProfileKey(intent);
    if (deletionIds.has(intent.deletionId) || deletionProfiles.has(profileKey)) corrupt();
    deletionIds.add(intent.deletionId);
    deletionProfiles.add(profileKey);
    deletingThreads.add(intent.threadId);
    validateDocumentDeletionIntent(intent, expectedScope, threadIds, runsById, state.artifacts);
  }
  for (const run of state.runs) {
    for (const event of run.events) {
      if (event.type !== "artifact.created" && event.type !== "artifact.updated") continue;
      const artifact = state.artifacts.find((item) => item.id === event.payload.artifact.id);
      if (!artifact || artifact.runId !== run.id || artifact.threadId !== run.threadId) corrupt();
      if (artifact.kind !== "file" && event.payload.receiptDigest !== undefined) corrupt();
      const terminalEvent = run.events.find((candidate) => TERMINAL_EVENT_TYPES.has(candidate.type));
      if (terminalEvent && event.seq >= terminalEvent.seq) corrupt();
    }
  }
  for (const artifact of state.artifacts.filter(({ kind }) => kind !== "file")) {
    const run = runsById.get(artifact.runId);
    if (!run.events.some((event) => event.type === "artifact.created" && event.payload?.artifact?.id === artifact.id)) {
      corrupt();
    }
  }
  for (const thread of state.threads) {
    const activeRunCount = state.runs.filter(
      (run) => run.threadId === thread.id && !TERMINAL_RUN_STATUSES.has(run.status)
    ).length;
    if (activeRunCount > 1) corrupt();
    const hasActiveRun = activeRunCount === 1;
    if ((thread.status === "running") !== hasActiveRun) corrupt();
    if (deletingThreads.has(thread.id) && (hasActiveRun || thread.status !== "idle")) corrupt();
  }
  const mutationReceiptIds = new Set();
  for (const receipt of state.mutationReceipts) {
    if (mutationReceiptIds.has(receipt.id)) corrupt();
    mutationReceiptIds.add(receipt.id);
    validateMutationReceipt(receipt, expectedScope);
  }
  return state;
}

function currentUid() {
  return typeof process.getuid === "function" ? process.getuid() : null;
}

function statOwnerIsTrusted(stat, { leaf = false } = {}) {
  const uid = currentUid();
  if (uid === null) return true;
  return leaf ? stat.uid === uid : stat.uid === uid || stat.uid === 0;
}

function safeMode(stat, expected, { allowStickyTestAncestor = false } = {}) {
  const mode = stat.mode & 0o7777;
  if (allowStickyTestAncestor && (mode & 0o1000) !== 0) return true;
  return expected === null ? (mode & 0o022) === 0 : (mode & 0o777) === expected;
}

async function lstatOrNull(target) {
  try {
    return await fs.lstat(target);
  } catch (error) {
    if (error?.code === "ENOENT") return null;
    unavailable(error);
  }
}

async function assertDirectory(target, { leaf = false, testOnly = false } = {}) {
  const stat = await lstatOrNull(target);
  if (!stat) return null;
  if (!stat.isDirectory() || stat.isSymbolicLink() || !statOwnerIsTrusted(stat, { leaf })) corrupt();
  const allowStickyTestAncestor = testOnly && !leaf && (stat.mode & 0o1000) !== 0;
  if (!safeMode(stat, leaf ? 0o700 : null, { allowStickyTestAncestor })) corrupt();
  return stat;
}

async function ensureDirectoryTree(target, { testOnly = false } = {}) {
  const parsed = path.parse(target);
  const parts = target.slice(parsed.root.length).split(path.sep).filter(Boolean);
  let cursor = parsed.root;
  for (let index = 0; index < parts.length; index += 1) {
    cursor = path.join(cursor, parts[index]);
    const leaf = index === parts.length - 1;
    let stat = await assertDirectory(cursor, { leaf, testOnly });
    if (!stat) {
      const parent = path.dirname(cursor);
      try {
        await fs.mkdir(cursor, { mode: 0o700 });
      } catch (error) {
        if (error?.code !== "EEXIST") unavailable(error);
      }
      stat = await assertDirectory(cursor, { leaf: true, testOnly });
      if (!stat) unavailable();
      await syncDirectory(parent);
    }
  }
  let real;
  try {
    real = await fs.realpath(target);
  } catch (error) {
    unavailable(error);
  }
  if (real !== target) corrupt();
}

async function ensurePrivateDirectory(target, stateRoot, options) {
  const relative = path.relative(stateRoot, target);
  if (relative.startsWith("..") || path.isAbsolute(relative)) corrupt();
  const parent = path.dirname(target);
  if (target !== stateRoot) await assertDirectory(parent, { leaf: true, testOnly: options.testOnly });
  let stat = await assertDirectory(target, { leaf: true, testOnly: options.testOnly });
  if (!stat) {
    try {
      await fs.mkdir(target, { mode: 0o700 });
    } catch (error) {
      if (error?.code !== "EEXIST") unavailable(error);
    }
    stat = await assertDirectory(target, { leaf: true, testOnly: options.testOnly });
    await syncDirectory(parent);
  }
  if (!stat) unavailable();
}

async function verifyRegularPrivateFile(handle, target) {
  let opened;
  let named;
  try {
    opened = await handle.stat();
    named = await fs.lstat(target);
  } catch (error) {
    unavailable(error);
  }
  if (
    !opened.isFile() ||
    !named.isFile() ||
    opened.isSymbolicLink?.() ||
    named.isSymbolicLink() ||
    opened.nlink !== 1 ||
    named.nlink !== 1 ||
    opened.dev !== named.dev ||
    opened.ino !== named.ino ||
    !statOwnerIsTrusted(opened, { leaf: true }) ||
    !safeMode(opened, 0o600)
  ) {
    corrupt();
  }
  if (opened.size > INTEGRATION_ANALYSIS_SESSION_LIMITS.maximumStateBytes) corrupt();
  return opened;
}

async function syncDirectory(directory) {
  let handle;
  try {
    handle = await fs.open(directory, fsConstants.O_RDONLY | O_NOFOLLOW);
    await handle.sync();
  } catch (error) {
    unavailable(error);
  } finally {
    await handle?.close().catch(() => {});
  }
}

export async function atomicReplacePrivateIntegrationAnalysisStateFile(
  target,
  serializedState,
  { temporaryPath } = {}
) {
  if (
    typeof target !== "string" ||
    !path.isAbsolute(target) ||
    path.normalize(target) !== target ||
    path.basename(target) !== "state.json" ||
    typeof temporaryPath !== "string" ||
    !path.isAbsolute(temporaryPath) ||
    path.normalize(temporaryPath) !== temporaryPath ||
    path.dirname(temporaryPath) !== path.dirname(target) ||
    temporaryPath === target ||
    typeof serializedState !== "string" ||
    !serializedState.endsWith("\n") ||
    byteLength(serializedState) > INTEGRATION_ANALYSIS_SESSION_LIMITS.maximumStateBytes
  ) {
    fail("ANALYSIS_STATE_WRITE_INVALID", "Durable analysis state write parameters are invalid.", { status: 500 });
  }
  const existing = await lstatOrNull(target);
  if (existing && (!existing.isFile() || existing.isSymbolicLink() || existing.nlink !== 1)) corrupt();
  let handle;
  try {
    handle = await fs.open(
      temporaryPath,
      openFlags(fsConstants.O_WRONLY | fsConstants.O_CREAT | fsConstants.O_EXCL),
      0o600
    );
    await handle.writeFile(serializedState, "utf8");
    await handle.sync();
    await handle.chmod(0o600);
    await handle.close();
    handle = null;
    const temporaryHandle = await fs.open(temporaryPath, openFlags(fsConstants.O_RDONLY));
    try {
      await verifyRegularPrivateFile(temporaryHandle, temporaryPath);
    } finally {
      await temporaryHandle.close();
    }
    await fs.rename(temporaryPath, target);
    const finalHandle = await fs.open(target, openFlags(fsConstants.O_RDONLY));
    try {
      await verifyRegularPrivateFile(finalHandle, target);
    } finally {
      await finalHandle.close();
    }
    await syncDirectory(path.dirname(target));
  } catch (error) {
    await handle?.close().catch(() => {});
    await fs.unlink(temporaryPath).catch(() => {});
    if (error instanceof IntegrationAnalysisSessionError) throw error;
    unavailable(error);
  }
}

function assertR67CompatibleState(state) {
  if (
    state.schemaVersion !== INTEGRATION_ANALYSIS_STATE_STORAGE_V3 ||
    state.documentCommitIntents.length !== 0 ||
    state.documentDeletionIntents.length !== 0 ||
    state.runs.some((run) => run.search !== undefined) ||
    state.threads.some(
      (thread) => thread.compaction !== undefined || thread.replay.prunedMessageCount !== 0
    ) ||
    state.threads.some((thread) => thread.messages.some((message) => message.attachments !== undefined)) ||
    state.artifacts.some((artifact) => !new Set(["plot", "table", "markdown"]).has(artifact.kind))
  ) {
    fail(
      "ANALYSIS_STATE_PERSISTENCE_INCOMPATIBLE",
      "r67-compatible-v2 persistence cannot store Search, image, or document state.",
      { status: 503 }
    );
  }
  return state;
}

function r67CompatibleStateForPersistence(state) {
  assertR67CompatibleState(state);
  return {
    schemaVersion: INTEGRATION_ANALYSIS_STATE_STORAGE_V2,
    scope: state.scope,
    revision: state.revision,
    threads: state.threads,
    runs: state.runs.map(({ lineagePreviousRunId: _lineagePreviousRunId, ...run }) => run),
    artifacts: state.artifacts,
    mutationReceipts: state.mutationReceipts,
  };
}

function envelopeForState(state, statePersistenceMode) {
  const persistedState =
    statePersistenceMode === INTEGRATION_ANALYSIS_STATE_PERSISTENCE_MODES.r67CompatibleV2
      ? r67CompatibleStateForPersistence(state)
      : state;
  const unsigned = {
    schemaVersion: integrationAnalysisStateStorageVersion(statePersistenceMode),
    state: persistedState,
  };
  return {
    ...unsigned,
    digest: contractDigest(unsigned),
  };
}

function serializeStateEnvelope(state, expectedScope, statePersistenceMode) {
  validateState(state, expectedScope);
  if (statePersistenceMode === INTEGRATION_ANALYSIS_STATE_PERSISTENCE_MODES.r67CompatibleV2) {
    assertR67CompatibleState(state);
  }
  const envelope = envelopeForState(state, statePersistenceMode);
  let serializedState;
  try {
    serializedState = `${canonicalJson(envelope)}\n`;
  } catch (error) {
    corrupt(error);
  }
  if (byteLength(serializedState) > INTEGRATION_ANALYSIS_SESSION_LIMITS.maximumStateBytes) {
    fail("ANALYSIS_STATE_FULL", "Durable analysis state capacity is exhausted.", { status: 409 });
  }
  return serializedState;
}

function inferRunLineage(state) {
  const runsById = new Map(state.runs.map((run) => [run?.id, run]));
  const inferred = new Map();
  for (const thread of state.threads) {
    if (!Array.isArray(thread?.messages)) continue;
    let latestRunId = null;
    for (const runId of thread.compaction?.compactedRunIds || []) {
      const run = runsById.get(runId);
      if (!run || run.threadId !== thread.id) continue;
      inferred.set(run.id, run.lineagePreviousRunId ?? null);
      latestRunId = run.id;
    }
    for (const message of thread.messages) {
      if (message?.role !== "user" || inferred.has(message.runId)) continue;
      const run = runsById.get(message.runId);
      if (!run || run.threadId !== thread.id) continue;
      inferred.set(run.id, run.previousRunId ?? latestRunId);
      latestRunId = run.id;
    }
  }
  return inferred;
}

function migrateMissingRunLineage(state) {
  if (!Array.isArray(state?.runs) || !Array.isArray(state?.threads)) return state;
  const missing = state.runs.some((run) =>
    run && !Object.prototype.hasOwnProperty.call(run, "lineagePreviousRunId")
  );
  if (!missing) return state;
  const inferred = inferRunLineage(state);
  return {
    ...state,
    runs: state.runs.map((run) => ({
      ...run,
      ...(!Object.prototype.hasOwnProperty.call(run, "lineagePreviousRunId")
        ? { lineagePreviousRunId: inferred.get(run.id) ?? null }
        : {}),
    })),
  };
}

function parseStateEnvelope(text, expectedScope, statePersistenceMode) {
  let envelope;
  try {
    envelope = JSON.parse(text);
  } catch (error) {
    corrupt(error);
  }
  exactState(
    envelope,
    ["schemaVersion", "state", "digest"],
    ["schemaVersion", "state", "digest"],
    "analysis state envelope"
  );
  if (
    envelope.schemaVersion !== INTEGRATION_ANALYSIS_SESSION_STORAGE_VERSION &&
    envelope.schemaVersion !== LEGACY_INTEGRATION_ANALYSIS_SESSION_STORAGE_VERSION
  ) {
    corrupt();
  }
  if (
    statePersistenceMode === INTEGRATION_ANALYSIS_STATE_PERSISTENCE_MODES.r67CompatibleV2 &&
    envelope.schemaVersion !== LEGACY_INTEGRATION_ANALYSIS_SESSION_STORAGE_VERSION
  ) {
    fail(
      "ANALYSIS_STATE_PERSISTENCE_INCOMPATIBLE",
      "r67-compatible-v2 persistence refuses a state root that crossed the native-v3 floor.",
      { status: 503 }
    );
  }
  stateDigest(envelope.digest, "analysis state envelope digest");
  const unsigned = { schemaVersion: envelope.schemaVersion, state: envelope.state };
  if (envelope.digest !== contractDigest(unsigned)) corrupt();
  let canonical;
  try {
    canonical = `${canonicalJson(envelope)}\n`;
  } catch (error) {
    corrupt(error);
  }
  if (canonical !== text) corrupt();
  if (envelope.schemaVersion === LEGACY_INTEGRATION_ANALYSIS_SESSION_STORAGE_VERSION) {
    if (
      envelope.state?.schemaVersion !== LEGACY_INTEGRATION_ANALYSIS_SESSION_STORAGE_VERSION ||
      !Array.isArray(envelope.state?.artifacts) ||
      envelope.state.artifacts.some((artifact) => artifact?.kind === "file")
    ) {
      // The prototype's v2 file records pointed at cloud-local blob storage.
      // Never migrate those records into the workstation-worker authority.
      corrupt();
    }
    const migrated = validateState(
      migrateMissingRunLineage({
        ...envelope.state,
        schemaVersion: INTEGRATION_ANALYSIS_SESSION_STORAGE_VERSION,
        documentCommitIntents: [],
        documentDeletionIntents: [],
      }),
      expectedScope
    );
    return statePersistenceMode === INTEGRATION_ANALYSIS_STATE_PERSISTENCE_MODES.r67CompatibleV2
      ? assertR67CompatibleState(migrated)
      : migrated;
  }
  return validateState(migrateMissingRunLineage(envelope.state), expectedScope);
}

function assertCanonicalMigrationSourceShape(envelope) {
  if (envelope.schemaVersion === LEGACY_INTEGRATION_ANALYSIS_SESSION_STORAGE_VERSION) {
    exactState(
      envelope.state,
      LEGACY_V2_STATE_KEYS,
      LEGACY_V2_STATE_KEYS,
      "legacy v2 analysis state"
    );
    if (
      envelope.state.schemaVersion !== LEGACY_INTEGRATION_ANALYSIS_SESSION_STORAGE_VERSION ||
      !Array.isArray(envelope.state.runs)
    ) {
      corrupt();
    }
    for (const run of envelope.state.runs) {
      exactState(run, LEGACY_V2_RUN_KEYS, LEGACY_V2_RUN_KEYS, "legacy v2 analysis run");
    }
    return;
  }
  if (envelope.schemaVersion === INTEGRATION_ANALYSIS_SESSION_STORAGE_VERSION) {
    if (
      envelope.state?.schemaVersion !== INTEGRATION_ANALYSIS_SESSION_STORAGE_VERSION ||
      !Array.isArray(envelope.state?.runs) ||
      envelope.state.runs.some(
        (run) => !run || !Object.prototype.hasOwnProperty.call(run, "lineagePreviousRunId")
      )
    ) {
      corrupt();
    }
    return;
  }
  corrupt();
}

export function parseIntegrationAnalysisStateMigrationSource(text, expectedScope) {
  let envelope;
  try {
    envelope = JSON.parse(text);
  } catch (error) {
    corrupt(error);
  }
  exactState(
    envelope,
    ["schemaVersion", "state", "digest"],
    ["schemaVersion", "state", "digest"],
    "analysis state migration envelope"
  );
  assertCanonicalMigrationSourceShape(envelope);
  const state = parseStateEnvelope(
    text,
    expectedScope,
    INTEGRATION_ANALYSIS_STATE_PERSISTENCE_MODES.nativeV3
  );
  return Object.freeze({
    sourceStorageVersion: envelope.schemaVersion,
    state,
  });
}

export function serializeIntegrationAnalysisStateForPersistence(
  state,
  expectedScope,
  statePersistenceMode
) {
  return serializeStateEnvelope(state, expectedScope, statePersistenceMode);
}

export function integrationAnalysisStateScopeDigest(scope) {
  return scopeDigest(scope);
}

function stateFilePaths(stateRoot, scope) {
  const id = scopeDigest(scope);
  const scopesDirectory = path.join(stateRoot, "scopes");
  const scopeDirectory = path.join(scopesDirectory, id);
  return Object.freeze({
    scopesDirectory,
    scopeDirectory,
    stateFile: path.join(scopeDirectory, "state.json"),
    attachmentsDirectory: path.join(scopeDirectory, ATTACHMENT_BLOB_DIRECTORY),
  });
}

function attachmentBlobPath(locations, referenceId) {
  if (typeof referenceId !== "string" || !/^aimg_[a-f0-9]{64}$/u.test(referenceId)) corrupt();
  const target = path.join(locations.attachmentsDirectory, `${referenceId}.bin`);
  if (path.dirname(target) !== locations.attachmentsDirectory) corrupt();
  return target;
}

async function verifyPrivateAttachmentFile(
  target,
  expected = null,
  { transferBytes = false, bufferLifecycle } = {}
) {
  let handle;
  let bytes = null;
  let transferred = false;
  try {
    handle = await fs.open(target, openFlags(fsConstants.O_RDONLY));
    const opened = await handle.stat();
    const named = await fs.lstat(target);
    if (
      !opened.isFile() || !named.isFile() || opened.isSymbolicLink?.() || named.isSymbolicLink() ||
      opened.nlink !== 1 || named.nlink !== 1 || opened.dev !== named.dev || opened.ino !== named.ino ||
      !statOwnerIsTrusted(opened, { leaf: true }) || !safeMode(opened, 0o600) ||
      opened.size < 16 || opened.size > INTEGRATION_ANALYSIS_SESSION_LIMITS.maximumAttachmentBytesEach ||
      (expected !== null && opened.size !== expected.byteLength)
    ) {
      corrupt();
    }
    bytes = ownAttachmentBuffer(
      await handle.readFile(),
      bufferLifecycle,
      transferBytes ? "retained-read" : "integrity-read"
    );
    if (bytes.length !== opened.size) corrupt();
    if (expected !== null) {
      const facts = inspectIntegrationAnalysisImageBytes(bytes, expected.mediaType);
      if (
        facts.byteLength !== expected.byteLength || facts.width !== expected.width ||
        facts.height !== expected.height || facts.sha256 !== expected.sha256
      ) {
        corrupt();
      }
    }
    if (transferBytes) {
      transferred = true;
      return Object.freeze({ stat: opened, bytes });
    }
    return Object.freeze({ stat: opened });
  } catch (error) {
    if (error instanceof IntegrationAnalysisSessionError) throw error;
    if (error?.code === "ENOENT") corrupt(error);
    unavailable(error);
  } finally {
    await handle?.close().catch(() => {});
    if (bytes !== null && !transferred) {
      wipeAttachmentBuffer(bytes, bufferLifecycle, "integrity-read-finally");
    }
  }
}

async function attachmentDirectoryEntries(locations, { optional = false, testOnly = false } = {}) {
  const stat = await assertDirectory(locations.attachmentsDirectory, { leaf: true, testOnly });
  if (!stat) {
    if (optional) return Object.freeze([]);
    await ensurePrivateDirectory(locations.attachmentsDirectory, locations.scopeDirectory, { testOnly });
  }
  let entries;
  try {
    entries = await fs.readdir(locations.attachmentsDirectory, { withFileTypes: true });
  } catch (error) {
    unavailable(error);
  }
  if (
    entries.length > INTEGRATION_ANALYSIS_SESSION_LIMITS.maximumRetainedAttachmentBlobsPerScope * 2 ||
    entries.some((entry) =>
      entry.isSymbolicLink() || !entry.isFile() ||
      (!ATTACHMENT_BLOB_FILE_PATTERN.test(entry.name) && !ATTACHMENT_BLOB_TEMP_PATTERN.test(entry.name))
    )
  ) {
    corrupt();
  }
  return Object.freeze(entries);
}

async function retainedAttachmentGlobalUsage(stateRoot, { testOnly, storagePolicy }) {
  const scopesDirectory = path.join(stateRoot, "scopes");
  const scopesStat = await assertDirectory(scopesDirectory, { leaf: true, testOnly });
  if (!scopesStat) corrupt();
  let scopes;
  try {
    scopes = await fs.readdir(scopesDirectory, { withFileTypes: true });
  } catch (error) {
    unavailable(error);
  }
  if (
    scopes.length > INTEGRATION_ANALYSIS_SESSION_LIMITS.maximumScopes ||
    scopes.some((entry) =>
      !entry.isDirectory() || entry.isSymbolicLink() || !/^[a-f0-9]{64}$/u.test(entry.name)
    )
  ) {
    corrupt();
  }
  let blobs = 0;
  let bytes = 0;
  for (const entry of scopes.sort((left, right) => compareText(left.name, right.name))) {
    const scopeDirectory = path.join(scopesDirectory, entry.name);
    if (path.dirname(scopeDirectory) !== scopesDirectory) corrupt();
    const scopeStat = await assertDirectory(scopeDirectory, { leaf: true, testOnly });
    if (!scopeStat) corrupt();
    const locations = Object.freeze({
      scopeDirectory,
      attachmentsDirectory: path.join(scopeDirectory, ATTACHMENT_BLOB_DIRECTORY),
    });
    const attachments = await attachmentDirectoryEntries(locations, { optional: true, testOnly });
    let removedTemporary = false;
    for (const attachment of attachments) {
      const target = path.join(locations.attachmentsDirectory, attachment.name);
      if (path.dirname(target) !== locations.attachmentsDirectory) corrupt();
      const stat = await fs.lstat(target).catch((error) => unavailable(error));
      const completed = ATTACHMENT_BLOB_FILE_PATTERN.test(attachment.name);
      if (
        !stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1 ||
        !statOwnerIsTrusted(stat, { leaf: true }) || !safeMode(stat, 0o600) ||
        stat.size < (completed ? 16 : 0) ||
        stat.size > INTEGRATION_ANALYSIS_SESSION_LIMITS.maximumAttachmentBytesEach
      ) {
        corrupt();
      }
      if (!completed) {
        try {
          await fs.unlink(target);
          removedTemporary = true;
        } catch (error) {
          if (error?.code !== "ENOENT") unavailable(error);
        }
        continue;
      }
      blobs += 1;
      bytes += stat.size;
      if (
        blobs > storagePolicy.maximumRetainedBlobsGlobal ||
        bytes > storagePolicy.maximumRetainedBytesGlobal
      ) {
        conflict(
          "ANALYSIS_ATTACHMENT_GLOBAL_CAPACITY_EXHAUSTED",
          "Global retained Agent image capacity is exhausted; delete old image threads and retry."
        );
      }
    }
    if (removedTemporary) await syncDirectory(locations.attachmentsDirectory);
  }
  return Object.freeze({ blobs, bytes });
}

function statfsInteger(value, label) {
  if (typeof value === "bigint" && value >= 0n) return value;
  if (Number.isSafeInteger(value) && value >= 0) return BigInt(value);
  fail("ANALYSIS_STORAGE_UNAVAILABLE", `${label} is invalid.`, { status: 503 });
}

async function attachmentFilesystemCapacity(target, statfsImpl, { testOnly }) {
  const directory = await assertDirectory(target, { leaf: true, testOnly });
  if (!directory) corrupt();
  let facts;
  try {
    facts = await statfsImpl(target, { bigint: true });
  } catch (error) {
    unavailable(error);
  }
  const blockSize = statfsInteger(facts?.bsize, "Attachment filesystem block size");
  const availableBlocks = statfsInteger(facts?.bavail, "Attachment filesystem available blocks");
  if (blockSize < 1n) {
    fail("ANALYSIS_STORAGE_UNAVAILABLE", "Attachment filesystem block size is invalid.", {
      status: 503,
    });
  }
  return Object.freeze({
    blockSize,
    availableBytes: blockSize * availableBlocks,
    device: directory.dev,
    inode: directory.ino,
  });
}

function attachmentAllocationBytes(additions, blockSize) {
  return additions.reduce((total, { descriptor }) => {
    const bytes = BigInt(descriptor.byteLength);
    return total + ((bytes + blockSize - 1n) / blockSize) * blockSize;
  }, 0n);
}

async function rollbackAttachmentTargets(directory, targets) {
  const failures = [];
  let changed = false;
  for (const target of targets) {
    if (path.dirname(target) !== directory) corrupt();
    try {
      await fs.unlink(target);
      changed = true;
    } catch (error) {
      if (error?.code !== "ENOENT") failures.push(error);
    }
  }
  if (changed) {
    try {
      await syncDirectory(directory);
    } catch (error) {
      failures.push(error);
    }
  }
  if (failures.length > 0) unavailable(new AggregateError(failures, "Attachment rollback failed."));
}

function referencedAttachmentIds(state) {
  const references = new Set();
  for (const thread of state.threads) {
    for (const message of thread.messages) {
      for (const attachment of message.attachments || []) references.add(attachment.referenceId);
    }
    for (const attachment of thread.compaction?.activeImage?.attachments || []) {
      references.add(attachment.referenceId);
    }
  }
  return references;
}

async function pruneUnreferencedAttachmentBlobs(scope, state, stateRoot, { testOnly }) {
  const locations = stateFilePaths(stateRoot, scope);
  const entries = await attachmentDirectoryEntries(locations, { optional: true, testOnly });
  if (entries.length === 0) return;
  const references = referencedAttachmentIds(state);
  let changed = false;
  for (const entry of entries) {
    const target = path.join(locations.attachmentsDirectory, entry.name);
    if (path.dirname(target) !== locations.attachmentsDirectory) corrupt();
    const stat = await fs.lstat(target).catch((error) => {
      if (error?.code === "ENOENT") return null;
      unavailable(error);
    });
    if (!stat) continue;
    if (
      !stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1 ||
      !statOwnerIsTrusted(stat, { leaf: true }) || !safeMode(stat, 0o600)
    ) {
      corrupt();
    }
    const referenceId = ATTACHMENT_BLOB_FILE_PATTERN.test(entry.name)
      ? entry.name.slice(0, -4)
      : null;
    if (referenceId !== null && references.has(referenceId)) continue;
    try {
      await fs.unlink(target);
      changed = true;
    } catch (error) {
      if (error?.code !== "ENOENT") unavailable(error);
    }
  }
  if (changed) await syncDirectory(locations.attachmentsDirectory);
}

async function writeAttachmentBlob(locations, attachment, bytes, bufferLifecycle) {
  const target = attachmentBlobPath(locations, attachment.referenceId);
  const existing = await lstatOrNull(target);
  if (existing) {
    await verifyPrivateAttachmentFile(target, attachment, { bufferLifecycle });
    return false;
  }
  const temporaryPath = path.join(
    locations.attachmentsDirectory,
    `.${attachment.referenceId}.${process.pid}.${crypto.randomBytes(12).toString("hex")}.tmp`
  );
  let handle;
  let createdTarget = false;
  let temporaryIdentity = null;
  try {
    handle = await fs.open(
      temporaryPath,
      openFlags(fsConstants.O_WRONLY | fsConstants.O_CREAT | fsConstants.O_EXCL),
      0o600
    );
    await handle.writeFile(bytes);
    await handle.sync();
    await handle.chmod(0o600);
    await handle.close();
    handle = null;
    const prepared = await fs.lstat(temporaryPath);
    temporaryIdentity = Object.freeze({ device: prepared.dev, inode: prepared.ino });
    await verifyPrivateAttachmentFile(temporaryPath, attachment, { bufferLifecycle });
    const raced = await lstatOrNull(target);
    if (raced) {
      await verifyPrivateAttachmentFile(target, attachment, { bufferLifecycle });
      await fs.unlink(temporaryPath);
    } else {
      await fs.rename(temporaryPath, target);
      createdTarget = true;
      await verifyPrivateAttachmentFile(target, attachment, { bufferLifecycle });
    }
    await syncDirectory(locations.attachmentsDirectory);
    return !raced;
  } catch (error) {
    await handle?.close().catch(() => {});
    const namedTarget = await lstatOrNull(target);
    const targetIsPreparedFile = temporaryIdentity !== null && namedTarget !== null &&
      namedTarget.dev === temporaryIdentity.device && namedTarget.ino === temporaryIdentity.inode;
    await rollbackAttachmentTargets(
      locations.attachmentsDirectory,
      createdTarget || targetIsPreparedFile ? [temporaryPath, target] : [temporaryPath]
    );
    if (error instanceof IntegrationAnalysisSessionError) throw error;
    unavailable(error);
  }
}

async function stageAttachmentBlobs(
  scope,
  state,
  stateRoot,
  staged,
  { testOnly, bufferLifecycle, storagePolicy, statfsImpl }
) {
  if (staged.length === 0) return Object.freeze([]);
  const locations = stateFilePaths(stateRoot, scope);
  await ensurePrivateDirectory(locations.attachmentsDirectory, locations.scopeDirectory, { testOnly });
  const scopeDirectoryIdentity = await assertDirectory(locations.scopeDirectory, { leaf: true, testOnly });
  const attachmentDirectoryIdentity = await assertDirectory(
    locations.attachmentsDirectory,
    { leaf: true, testOnly }
  );
  if (
    !scopeDirectoryIdentity || !attachmentDirectoryIdentity ||
    scopeDirectoryIdentity.dev !== attachmentDirectoryIdentity.dev
  ) {
    corrupt();
  }
  await pruneUnreferencedAttachmentBlobs(scope, state, stateRoot, { testOnly });
  const entries = await attachmentDirectoryEntries(locations, { testOnly });
  let retainedBytes = 0;
  const retainedNames = new Set();
  for (const entry of entries) {
    if (!ATTACHMENT_BLOB_FILE_PATTERN.test(entry.name)) continue;
    const target = path.join(locations.attachmentsDirectory, entry.name);
    const stat = await fs.lstat(target).catch((error) => unavailable(error));
    if (
      !stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1 ||
      !statOwnerIsTrusted(stat, { leaf: true }) || !safeMode(stat, 0o600) ||
      stat.size < 16 || stat.size > INTEGRATION_ANALYSIS_SESSION_LIMITS.maximumAttachmentBytesEach
    ) {
      corrupt();
    }
    retainedNames.add(entry.name);
    retainedBytes += stat.size;
  }
  const additions = staged.filter(({ descriptor }) => !retainedNames.has(`${descriptor.referenceId}.bin`));
  const addedBytes = additions.reduce((total, { descriptor }) => total + descriptor.byteLength, 0);
  if (
    retainedNames.size + additions.length >
      INTEGRATION_ANALYSIS_SESSION_LIMITS.maximumRetainedAttachmentBlobsPerScope ||
    retainedBytes + addedBytes > INTEGRATION_ANALYSIS_SESSION_LIMITS.maximumRetainedAttachmentBytesPerScope
  ) {
    conflict("ANALYSIS_ATTACHMENT_CAPACITY_EXHAUSTED", "Retained Agent image capacity is exhausted; delete an old thread and retry.");
  }
  const globalUsage = await retainedAttachmentGlobalUsage(stateRoot, { testOnly, storagePolicy });
  if (
    globalUsage.blobs + additions.length > storagePolicy.maximumRetainedBlobsGlobal ||
    globalUsage.bytes + addedBytes > storagePolicy.maximumRetainedBytesGlobal
  ) {
    conflict(
      "ANALYSIS_ATTACHMENT_GLOBAL_CAPACITY_EXHAUSTED",
      "Global retained Agent image capacity is exhausted; delete old image threads and retry."
    );
  }
  const before = await attachmentFilesystemCapacity(
    locations.attachmentsDirectory,
    statfsImpl,
    { testOnly }
  );
  const allocationBytes = attachmentAllocationBytes(additions, before.blockSize);
  const stateHeadroom =
    ((BigInt(INTEGRATION_ANALYSIS_SESSION_LIMITS.maximumStateBytes) + before.blockSize - 1n) /
      before.blockSize) * before.blockSize;
  const reserve = BigInt(storagePolicy.minimumFreeBytesAfterWrite);
  if (before.availableBytes < reserve + allocationBytes + stateHeadroom) {
    conflict(
      "ANALYSIS_ATTACHMENT_STORAGE_RESERVE",
      "Retained Agent image storage must preserve its filesystem free-space reserve."
    );
  }
  const createdTargets = [];
  try {
    for (const { descriptor, bytes } of staged) {
      if (await writeAttachmentBlob(locations, descriptor, bytes, bufferLifecycle)) {
        createdTargets.push(attachmentBlobPath(locations, descriptor.referenceId));
      }
    }
    const after = await attachmentFilesystemCapacity(
      locations.attachmentsDirectory,
      statfsImpl,
      { testOnly }
    );
    if (
      after.device !== before.device || after.inode !== before.inode ||
      after.blockSize !== before.blockSize ||
      after.availableBytes < reserve + stateHeadroom
    ) {
      conflict(
        "ANALYSIS_ATTACHMENT_STORAGE_RESERVE",
        "Retained Agent image storage crossed its filesystem free-space reserve."
      );
    }
  } catch (error) {
    await rollbackAttachmentTargets(locations.attachmentsDirectory, createdTargets);
    throw error;
  }
  return Object.freeze(staged.map(({ descriptor }) => Object.freeze({ ...descriptor })));
}

async function readAttachmentBlobs(scope, stateRoot, descriptors, bufferLifecycle) {
  if (!descriptors || descriptors.length === 0) return Object.freeze([]);
  const locations = stateFilePaths(stateRoot, scope);
  const directory = await assertDirectory(locations.attachmentsDirectory, { leaf: true });
  if (!directory) corrupt();
  const attachments = [];
  let totalBytes = 0;
  try {
    for (const descriptor of descriptors) {
      const read = await verifyPrivateAttachmentFile(
        attachmentBlobPath(locations, descriptor.referenceId),
        descriptor,
        { transferBytes: true, bufferLifecycle }
      );
      attachments.push(Object.freeze({ ...descriptor, bytes: read.bytes }));
      totalBytes += read.bytes.length;
      if (totalBytes > INTEGRATION_ANALYSIS_SESSION_LIMITS.maximumAttachmentBytesPerMessage) corrupt();
    }
    return Object.freeze(attachments);
  } catch (error) {
    wipeStagedAttachmentBuffers(attachments, bufferLifecycle, "retained-read-rollback");
    throw error;
  }
}

function validateActivationProof(value, { required }) {
  if (value === undefined || value === null) {
    if (required) {
      fail("ANALYSIS_CONFIGURATION_INVALID", "A pinned execution activation proof is required.", { status: 500 });
    }
    return null;
  }
  const proof = exact(
    value,
    [
      "schemaVersion",
      "ready",
      "publicActivationReady",
      "workerCapabilityDigest",
      "workerHealthDigest",
      "coordinatorProtocolDigest",
      "coordinatorHealthDigest",
      "runtimeProfile",
      "runtimeBundleRootDigest",
      "seccompPolicyDigest",
      "cgroupPolicyDigest",
      "digest",
    ],
    [
      "schemaVersion",
      "ready",
      "publicActivationReady",
      "workerCapabilityDigest",
      "workerHealthDigest",
      "coordinatorProtocolDigest",
      "coordinatorHealthDigest",
      "runtimeProfile",
      "runtimeBundleRootDigest",
      "seccompPolicyDigest",
      "cgroupPolicyDigest",
      "digest",
    ],
    "execution activation proof"
  );
  if (
    !Object.isFrozen(proof) ||
    proof.schemaVersion !== INTEGRATION_ANALYSIS_COORDINATOR_SCHEMA_VERSION ||
    proof.ready !== true ||
    proof.publicActivationReady !== true ||
    typeof proof.runtimeProfile !== "string" ||
    !/^[A-Za-z0-9._+~-]{1,192}$/u.test(proof.runtimeProfile)
  ) {
    fail("ANALYSIS_CONFIGURATION_INVALID", "Execution activation proof is not immutable and ready.", { status: 500 });
  }
  for (const field of [
    "workerCapabilityDigest",
    "workerHealthDigest",
    "coordinatorProtocolDigest",
    "coordinatorHealthDigest",
    "runtimeBundleRootDigest",
    "seccompPolicyDigest",
    "cgroupPolicyDigest",
    "digest",
  ]) {
    if (typeof proof[field] !== "string" || !/^[a-f0-9]{64}$/u.test(proof[field])) {
      fail("ANALYSIS_CONFIGURATION_INVALID", "Execution activation proof contains an invalid digest.", { status: 500 });
    }
  }
  const { digest: suppliedDigest, ...unsigned } = proof;
  if (suppliedDigest !== contractDigest(unsigned)) {
    fail("ANALYSIS_CONFIGURATION_INVALID", "Execution activation proof digest is invalid.", { status: 500 });
  }
  return Object.freeze({ ...unsigned, digest: suppliedDigest });
}

function openFlags(mode) {
  return mode | O_NOFOLLOW;
}

function createService(options, { testOnly }) {
  const analysisRunner = options.analysisRunner;
  const plannerActivation = options.plannerActivation || null;
  const documentWorkerClient = options.documentWorkerClient;
  const fileWorkerClient = options.fileWorkerClient;
  const visionClient = options.visionClient;
  const visionActivation = options.visionActivation;
  const attachmentBufferLifecycle = testOnly ? options.attachmentBufferLifecycle : undefined;
  const beforeAttachmentRetryCreate = testOnly ? options.beforeAttachmentRetryCreate : undefined;
  const fixedAttachmentStoragePolicy = attachmentStoragePolicy(options.attachmentStoragePolicy, {
    testOnly,
  });
  const attachmentStatfs = testOnly && options.attachmentStatfs !== undefined
    ? options.attachmentStatfs
    : fs.statfs;
  const beforeStartupRecoveryScope = testOnly ? options.beforeStartupRecoveryScope : undefined;
  if (attachmentBufferLifecycle !== undefined && typeof attachmentBufferLifecycle !== "function") {
    fail("ANALYSIS_CONFIGURATION_INVALID", "Test attachment buffer lifecycle observer is invalid.", {
      status: 500,
    });
  }
  if (beforeAttachmentRetryCreate !== undefined && typeof beforeAttachmentRetryCreate !== "function") {
    fail("ANALYSIS_CONFIGURATION_INVALID", "Test attachment retry barrier is invalid.", {
      status: 500,
    });
  }
  if (typeof attachmentStatfs !== "function") {
    fail("ANALYSIS_CONFIGURATION_INVALID", "Test attachment filesystem probe is invalid.", {
      status: 500,
    });
  }
  if (beforeStartupRecoveryScope !== undefined && typeof beforeStartupRecoveryScope !== "function") {
    fail("ANALYSIS_CONFIGURATION_INVALID", "Test startup recovery observer is invalid.", {
      status: 500,
    });
  }
  const statePersistenceMode =
    options.statePersistenceMode ??
    (testOnly ? INTEGRATION_ANALYSIS_STATE_PERSISTENCE_MODES.nativeV3 : null);
  if (statePersistenceMode === null) {
    fail("ANALYSIS_CONFIGURATION_INVALID", "A fixed state persistence mode is required.", { status: 500 });
  }
  try {
    integrationAnalysisStateStorageVersion(statePersistenceMode);
  } catch (error) {
    fail("ANALYSIS_CONFIGURATION_INVALID", "State persistence mode is invalid.", { status: 500, cause: error });
  }
  const includeActiveImageContext =
    statePersistenceMode === INTEGRATION_ANALYSIS_STATE_PERSISTENCE_MODES.nativeV3;
  const serviceOwnedThread = (thread, { includeMessages = true } = {}) =>
    ownedThread(thread, { includeMessages, includeActiveImageContext });
  if (!analysisRunner || typeof analysisRunner.run !== "function") {
    fail("ANALYSIS_CONFIGURATION_INVALID", "A trusted analysis runner is required.", { status: 500 });
  }
  if (!testOnly) {
    try {
      assertIntegrationAnalysisPlanner(analysisRunner, { requireSystemdCredential: true });
      assertIntegrationAnalysisPlannerActivation(plannerActivation, {
        planner: analysisRunner,
        requireSystemdCredential: true,
      });
    } catch (error) {
      fail("ANALYSIS_CONFIGURATION_INVALID", "The analysis runner lacks its bound production activation.", {
        status: 500,
        cause: error,
      });
    }
  }
  const stateRoot = normalizeStateRoot(options.stateRoot, { testOnly });
  if (documentWorkerClient !== undefined) {
    try {
      assertIntegrationDocumentWorkerClient(documentWorkerClient, { allowTestOnly: testOnly });
    } catch (error) {
      fail("ANALYSIS_CONFIGURATION_INVALID", "The document worker client authority is invalid.", {
        status: 500,
        cause: error,
      });
    }
  }
  if (fileWorkerClient !== undefined) {
    try {
      assertIntegrationFileWorkerClient(fileWorkerClient, { allowTestOnly: testOnly });
    } catch (error) {
      fail("ANALYSIS_CONFIGURATION_INVALID", "The file worker client authority is invalid.", {
        status: 500,
        cause: error,
      });
    }
  }
  if (!testOnly && plannerActivation?.documentWorker !== undefined && documentWorkerClient === undefined) {
    fail("ANALYSIS_CONFIGURATION_INVALID", "Document worker activation has no bound client.", { status: 500 });
  }
  if (!testOnly && plannerActivation?.fileWorker !== undefined && fileWorkerClient === undefined) {
    fail("ANALYSIS_CONFIGURATION_INVALID", "File worker activation has no bound client.", { status: 500 });
  }
  if ((visionClient === undefined) !== (visionActivation === undefined)) {
    fail("ANALYSIS_CONFIGURATION_INVALID", "Analysis vision client and activation must be bound together.", {
      status: 500,
    });
  }
  if (visionClient !== undefined) {
    try {
      assertIntegrationAnalysisVisionClient(visionClient, { allowTestOnly: testOnly });
      assertIntegrationAnalysisVisionActivation(visionActivation, {
        client: visionClient,
        allowTestOnly: testOnly,
      });
    } catch (error) {
      fail("ANALYSIS_CONFIGURATION_INVALID", "Analysis vision activation is invalid.", {
        status: 500,
        cause: error,
      });
    }
  }
  const activationProof = validateActivationProof(
    testOnly ? options.activationProof : plannerActivation.readinessProof,
    { required: !testOnly }
  );
  const now = testOnly && typeof options.now === "function" ? options.now : () => new Date();
  const runnerDigest =
    typeof analysisRunner.attestation?.digest === "string" && /^[a-f0-9]{64}$/u.test(analysisRunner.attestation.digest)
      ? analysisRunner.attestation.digest
      : testOnly
        ? contractDigest({ testOnlyRunner: true })
        : ZERO_DIGEST;
  const fixedCoordinatorDigest = plannerActivation?.coordinatorDigest || ZERO_DIGEST;
  const plannerActivationDigest = plannerActivation?.digest || ZERO_DIGEST;
  const plannerRoleStates = plannerActivation?.roles;
  const searchEnabled = testOnly
    ? options.searchEnabled === true
    : plannerActivation?.groundedSearch?.enabled === true && plannerActivation?.groundedSearch?.ready === true;
  if (testOnly && options.searchEnabled !== undefined && typeof options.searchEnabled !== "boolean") {
    fail("ANALYSIS_CONFIGURATION_INVALID", "Test grounded search capability flag is invalid.", { status: 500 });
  }
  const documentCreationEnabled = testOnly
    ? options.documentWorkerEnabled === true
    : plannerActivation?.documentWorker?.ready === true && plannerActivation?.documentWorker?.creationEnabled === true;
  if (testOnly && options.documentWorkerEnabled !== undefined && typeof options.documentWorkerEnabled !== "boolean") {
    fail("ANALYSIS_CONFIGURATION_INVALID", "Test document worker capability flag is invalid.", { status: 500 });
  }
  const fileCreationEnabled = testOnly
    ? options.fileWorkerEnabled === true
    : plannerActivation?.fileWorker?.ready === true && plannerActivation?.fileWorker?.creationEnabled === true;
  if (testOnly && options.fileWorkerEnabled !== undefined && typeof options.fileWorkerEnabled !== "boolean") {
    fail("ANALYSIS_CONFIGURATION_INVALID", "Test file worker capability flag is invalid.", { status: 500 });
  }
  if (
    statePersistenceMode === INTEGRATION_ANALYSIS_STATE_PERSISTENCE_MODES.r67CompatibleV2 &&
    (searchEnabled || documentCreationEnabled || documentWorkerClient !== undefined ||
      fileCreationEnabled || fileWorkerClient !== undefined || visionClient !== undefined)
  ) {
    fail(
      "ANALYSIS_CONFIGURATION_INVALID",
      "r67-compatible-v2 persistence forbids Search, document worker, and image activation.",
      { status: 500 }
    );
  }
  if (documentCreationEnabled && documentWorkerClient === undefined) {
    fail("ANALYSIS_CONFIGURATION_INVALID", "Enabled document creation requires its worker client.", { status: 500 });
  }
  if (fileCreationEnabled && fileWorkerClient === undefined) {
    fail("ANALYSIS_CONFIGURATION_INVALID", "Enabled file creation requires its worker client.", { status: 500 });
  }
  const fixedMutationRecoveryAuthority = mutationRecoveryAuthority();
  const fixedAttachmentAuthority = attachmentAuthority(visionActivation, stateRoot);
  const activeRuns = new Map();
  // Durable runs waiting for the existing bounded queue, not a second executor.
  const deferredPaperScopes = new Map();
  let paperRecoveryScan = null;
  const pendingDocumentArtifacts = new Map();
  const runQueue = [];
  const pendingAdmissionsByScope = new Map();
  let pendingAdmissions = 0;
  const ownershipLockPath = path.join(stateRoot, ".analysis-session-owner.lock");
  let plannerRunsInFlight = 0;
  let exclusiveTail = Promise.resolve();
  const scopeTails = new Map();

  // A root-wide writer still covers every durable check, reservation and write.
  // A second FIFO bounds optional recovery to a single outstanding worker.
  function createFifoLock() {
    let tail = Promise.resolve();
    return () => {
      const previous = tail;
      const { promise, resolve: release } = Promise.withResolvers();
      tail = promise;
      return previous.then(() => release);
    };
  }
  const acquireWriter = createFifoLock();
  const acquireRecovery = createFifoLock();
  let visionTail = Promise.resolve();
  let ownershipPromise = null;
  let ownershipTask = null;
  let ownershipRelease = null;
  let ownershipHeld = false;
  let draining = false;
  let drainMode = null;
  let drainTask = null;
  let escalateTimedOutWait = null;
  let stateAccessClosed = false;
  let closed = false;
  let startupRecoveryProof = null;
  let startupRecoveryPromise = null;
  let startupRecoveryInProgress = false;

  function timestamp() {
    const value = now();
    const date = value instanceof Date ? value : new Date(value);
    if (!Number.isFinite(date.valueOf())) unavailable();
    return date.toISOString();
  }

  function pendingStateWork() {
    return Promise.all([exclusiveTail, ...scopeTails.values()]);
  }

  // Pre-listen recovery needs one uninterrupted view of the entire root.
  function exclusively(task) {
    const operation = pendingStateWork().then(task);
    exclusiveTail = operation.catch(() => {});
    return operation;
  }

  function withStateWriter(key, task) {
    const operation = Promise.all([exclusiveTail, scopeTails.get(key)]).then(async () => {
      let releaseWriter = await acquireWriter();
      let releaseRecovery;
      const locks = {
        async reserveRecovery() {
          releaseWriter();
          releaseRecovery = await acquireRecovery();
          releaseWriter = await acquireWriter();
        },
        async callWorker(request) {
          if (!releaseRecovery) throw new Error("Worker recovery reservation is required");
          releaseWriter();
          try {
            return await request();
          } finally {
            releaseWriter = await acquireWriter();
          }
        },
      };
      try {
        return await task(locks);
      } finally {
        releaseWriter();
        releaseRecovery?.();
      }
    });
    const forget = () => {
      if (scopeTails.get(key) === done) scopeTails.delete(key);
    };
    const done = operation.then(forget, forget);
    scopeTails.set(key, done);
    return operation;
  }

  function serializedVision(task, signal) {
    const run = async () => {
      if (signal?.aborted) {
        fail("ANALYSIS_CANCELLED", "Image inspection was cancelled before local vision execution.", {
          status: 409,
          cause: signal.reason,
        });
      }
      return task();
    };
    const operation = visionTail.then(run, run);
    visionTail = operation.catch(() => {});
    return operation;
  }

  async function ensureOwnership() {
    if (stateAccessClosed || closed) {
      fail("ANALYSIS_SERVICE_CLOSED", "Durable analysis service ownership has been released.", { status: 503 });
    }
    if (ownershipHeld) return;
    if (!ownershipPromise) {
      ownershipPromise = (async () => {
        await ensureDirectoryTree(stateRoot, { testOnly });
        let acquiredResolve;
        let acquiredReject;
        const acquired = new Promise((resolve, reject) => {
          acquiredResolve = resolve;
          acquiredReject = reject;
        });
        const hold = new Promise((resolve) => {
          ownershipRelease = resolve;
        });
        ownershipTask = withDirectoryLock(
          ownershipLockPath,
          async () => {
            ownershipHeld = true;
            acquiredResolve();
            await hold;
            ownershipHeld = false;
          },
          { waitMs: 0 }
        );
        ownershipTask.catch(acquiredReject);
        await acquired;
      })();
    }
    const acquisition = ownershipPromise;
    try {
      await acquisition;
    } catch (error) {
      if (error instanceof IntegrationAnalysisSessionError) throw error;
      if (error?.code === "INTEGRATION_AUTHORITY_BUSY") {
        // A later request can acquire the root after its current owner releases it.
        if (ownershipPromise === acquisition) ownershipPromise = null;
        fail("ANALYSIS_SERVICE_BUSY", "Another durable analysis service owns this state root.", {
          status: 503,
          cause: error,
        });
      }
      unavailable(error);
    }
  }

  async function releaseOwnership() {
    if (!ownershipPromise) return;
    try {
      await ownershipPromise;
    } catch {
      return;
    }
    ownershipRelease?.();
    try {
      await ownershipTask;
      await syncDirectory(stateRoot);
    } catch (error) {
      if (error instanceof IntegrationAnalysisSessionError) throw error;
      unavailable(error);
    }
  }

  async function ensureRoot({ allowStartupResidue = false } = {}) {
    await ensureOwnership();
    const { scopesDirectory } = stateFilePaths(stateRoot, {
      principalId: "a".repeat(16),
      browserSessionId: "0".repeat(64),
    });
    await ensurePrivateDirectory(scopesDirectory, stateRoot, { testOnly });
    let entries;
    try {
      entries = await fs.readdir(scopesDirectory, { withFileTypes: true });
    } catch (error) {
      unavailable(error);
    }
    if (entries.length > INTEGRATION_ANALYSIS_SESSION_LIMITS.maximumScopes + (allowStartupResidue ? 16 : 0)) corrupt();
    for (const entry of entries) {
      if (
        !entry.isDirectory() ||
        entry.isSymbolicLink() ||
        (!/^[a-f0-9]{64}$/u.test(entry.name) && !(allowStartupResidue && STATE_SCOPE_TEMP_PATTERN.test(entry.name)))
      ) corrupt();
    }
  }

  function startupRecoveryTimeout() {
    fail(
      "ANALYSIS_STARTUP_RECOVERY_TIMEOUT",
      "Durable analysis startup recovery exceeded its bounded deadline.",
      { status: 504 }
    );
  }

  function throwIfStartupRecoveryExpired(signal) {
    if (signal.aborted) startupRecoveryTimeout();
  }

  async function reclaimStartupStateResidue(signal) {
    throwIfStartupRecoveryExpired(signal);
    await ensureRoot({ allowStartupResidue: true });
    const scopesDirectory = path.join(stateRoot, "scopes");
    const entries = await fs.readdir(scopesDirectory, { withFileTypes: true }).catch((error) => {
      unavailable(error);
    });
    if (entries.length > INTEGRATION_ANALYSIS_SESSION_LIMITS.maximumScopes + 16) corrupt();
    let temporaryFiles = 0;
    let temporaryScopes = 0;
    const staged = entries.filter((entry) => STATE_SCOPE_TEMP_PATTERN.test(entry.name));
    if (staged.length > 16) corrupt();
    for (const entry of staged.sort((left, right) => compareText(left.name, right.name))) {
      throwIfStartupRecoveryExpired(signal);
      if (!entry.isDirectory() || entry.isSymbolicLink()) corrupt();
      const stagedMatch = STATE_SCOPE_TEMP_PATTERN.exec(entry.name);
      const temporaryScope = path.join(scopesDirectory, entry.name);
      const identity = await assertDirectory(temporaryScope, { leaf: true, testOnly });
      if (!identity) corrupt();
      const children = await fs.readdir(temporaryScope, { withFileTypes: true });
      const invalidStagedChildren =
        children.length > 1 ||
        children.some((child) =>
          child.isSymbolicLink() ||
          !child.isFile() ||
          (child.name !== "state.json" && STATE_FILE_TEMP_PATTERN.exec(child.name)?.[1] !== stagedMatch[2])
        );
      if (invalidStagedChildren) corrupt();
      for (const child of children) {
        let handle;
        const target = path.join(temporaryScope, child.name);
        try {
          handle = await fs.open(target, openFlags(fsConstants.O_RDONLY));
          await verifyRegularPrivateFile(handle, target);
        } finally {
          await handle?.close().catch(() => {});
        }
      }
      const stable = await assertDirectory(temporaryScope, { leaf: true, testOnly });
      if (!stable || stable.dev !== identity.dev || stable.ino !== identity.ino) corrupt();
      await fs.rm(temporaryScope, { recursive: true, force: false, maxRetries: 5, retryDelay: 10 });
      await syncDirectory(scopesDirectory);
      temporaryScopes += 1;
    }
    const canonicalEntries = await fs.readdir(scopesDirectory, { withFileTypes: true });
    for (const entry of canonicalEntries.sort((left, right) => compareText(left.name, right.name))) {
      throwIfStartupRecoveryExpired(signal);
      if (!entry.isDirectory() || entry.isSymbolicLink() || !/^[a-f0-9]{64}$/u.test(entry.name)) corrupt();
      const scopeDirectory = path.join(scopesDirectory, entry.name);
      if (!(await assertDirectory(scopeDirectory, { leaf: true, testOnly }))) corrupt();
      const names = await fs.readdir(scopeDirectory, { withFileTypes: true });
      const temporary = names.filter(({ name }) => STATE_FILE_TEMP_PATTERN.test(name));
      if (temporary.length > 16) corrupt();
      if (!names.some((item) => item.name === "state.json" && item.isFile() && !item.isSymbolicLink())) {
        corrupt();
      }
      for (const candidate of temporary.sort((left, right) => compareText(left.name, right.name))) {
        throwIfStartupRecoveryExpired(signal);
        if (!candidate.isFile() || candidate.isSymbolicLink()) corrupt();
        const temporaryPath = path.join(scopeDirectory, candidate.name);
        let handle;
        try {
          handle = await fs.open(temporaryPath, openFlags(fsConstants.O_RDONLY));
          const opened = await verifyRegularPrivateFile(handle, temporaryPath);
          const named = await fs.lstat(temporaryPath);
          if (named.dev !== opened.dev || named.ino !== opened.ino || named.size !== opened.size) corrupt();
          await fs.unlink(temporaryPath);
          temporaryFiles += 1;
        } catch (error) {
          if (error instanceof IntegrationAnalysisSessionError) throw error;
          if (error?.code !== "ENOENT") unavailable(error);
        } finally {
          await handle?.close().catch(() => {});
        }
        await syncDirectory(scopeDirectory);
      }
      const remaining = await fs.readdir(scopeDirectory, { withFileTypes: true });
      if (remaining.some(({ name }) => name.startsWith(".state."))) corrupt();
      if (!remaining.some((item) => item.name === "state.json" && item.isFile() && !item.isSymbolicLink())) corrupt();
    }
    throwIfStartupRecoveryExpired(signal);
    return Object.freeze({ temporaryFiles, temporaryScopes });
  }

  async function startupScopeInventory(signal) {
    throwIfStartupRecoveryExpired(signal);
    await ensureRoot();
    const scopesDirectory = path.join(stateRoot, "scopes");
    let entries;
    try {
      entries = await fs.readdir(scopesDirectory, { withFileTypes: true });
    } catch (error) {
      unavailable(error);
    }
    if (
      entries.length > INTEGRATION_ANALYSIS_SESSION_LIMITS.maximumScopes ||
      entries.some((entry) =>
        !entry.isDirectory() || entry.isSymbolicLink() || !/^[a-f0-9]{64}$/u.test(entry.name)
      )
    ) {
      corrupt();
    }
    const scopes = [];
    for (const entry of entries.sort((left, right) => compareText(left.name, right.name))) {
      throwIfStartupRecoveryExpired(signal);
      const scopeDirectory = path.join(scopesDirectory, entry.name);
      if (path.dirname(scopeDirectory) !== scopesDirectory) corrupt();
      const directory = await assertDirectory(scopeDirectory, { leaf: true, testOnly });
      if (!directory) corrupt();
      const stateFile = path.join(scopeDirectory, "state.json");
      let handle;
      try {
        handle = await fs.open(stateFile, openFlags(fsConstants.O_RDONLY));
        const opened = await verifyRegularPrivateFile(handle, stateFile);
        if (opened.size < 1 || opened.size > INTEGRATION_ANALYSIS_SESSION_LIMITS.maximumStateBytes) corrupt();
        const text = await handle.readFile("utf8");
        if (Buffer.byteLength(text, "utf8") !== opened.size) corrupt();
        let candidate;
        try {
          candidate = JSON.parse(text)?.state?.scope;
        } catch (error) {
          corrupt(error);
        }
        const scope = normalizeScopeFromContext(candidate);
        if (scopeDigest(scope) !== entry.name) corrupt();
        const state = parseStateEnvelope(text, scope, statePersistenceMode);
        scopes.push(Object.freeze({
          digest: entry.name,
          scope,
          nonterminalRuns: state.runs.filter((run) => !TERMINAL_RUN_STATUSES.has(run.status)).length,
          pendingDocumentIntents: pendingOptionalDocumentRunCount(state),
          recoverablePaperRuns: state.runs.filter(run => !TERMINAL_RUN_STATUSES.has(run.status) &&
            !hasPendingDocumentCommitIntent(state, run.id) &&
            (activeRuns.get(run.id)?.recoveringPaper || canRecoverPaper(run))).length,
        }));
      } catch (error) {
        if (error instanceof IntegrationAnalysisSessionError) throw error;
        if (error?.code === "ENOENT") corrupt(error);
        unavailable(error);
      } finally {
        await handle?.close().catch(() => {});
      }
    }
    throwIfStartupRecoveryExpired(signal);
    return Object.freeze(scopes);
  }

  async function recoverBeforeListen(optionsValue = {}) {
    const options = exact(
      optionsValue,
      ["timeoutMs"],
      [],
      "analysis startup recovery options"
    );
    const timeoutMs = integrationBoundedInteger(
      options.timeoutMs ?? INTEGRATION_ANALYSIS_STARTUP_RECOVERY_TIMEOUT_MS,
      "analysis startup recovery timeoutMs",
      { minimum: 100, maximum: 300_000 }
    );
    if (startupRecoveryProof) return startupRecoveryProof;
    if (startupRecoveryPromise) return startupRecoveryPromise;
    const operation = exclusively(async () => {
      if (closed || stateAccessClosed) {
        fail("ANALYSIS_SERVICE_CLOSED", "Durable analysis startup recovery is unavailable after close.", {
          status: 503,
        });
      }
      const native = statePersistenceMode === INTEGRATION_ANALYSIS_STATE_PERSISTENCE_MODES.nativeV3;
      const existingRuns = new Set(activeRuns.keys());
      startupRecoveryInProgress = true;
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(new Error("analysis startup recovery deadline")), timeoutMs);
      timer.unref?.();
      try {
        await reclaimStartupStateResidue(controller.signal);
        if (!native) {
          const unsigned = Object.freeze({
            schemaVersion: INTEGRATION_ANALYSIS_STARTUP_RECOVERY_SCHEMA_VERSION,
            owner: "aginti",
            beforeListen: true,
            performed: false,
            statePersistenceMode,
            scopeCount: null,
            nonterminalRunsObserved: null,
            nonterminalRunsRecovered: 0,
            nonterminalRunsRemaining: null,
            deferredOptionalDocumentRuns: null,
            pendingDocumentIntentsObserved: null,
            recoveryScopeDigests: Object.freeze([]),
            bounded: true,
            timeoutMs,
          });
          startupRecoveryProof = Object.freeze({ ...unsigned, digest: contractDigest(unsigned) });
          return startupRecoveryProof;
        }
        const before = await startupScopeInventory(controller.signal);
        let recoveredRuns = 0;
        let deferredOptionalDocumentRuns = 0;
        let rescheduledPaperRuns = 0;
        let deferredPaperRuns = 0;
        const recoveryScopeDigests = [];
        for (let index = 0; index < before.length; index += 1) {
          throwIfStartupRecoveryExpired(controller.signal);
          const item = before[index];
          if (beforeStartupRecoveryScope) {
            await beforeStartupRecoveryScope(Object.freeze({
              index,
              scopeDigest: item.digest,
              signal: controller.signal,
            }));
            throwIfStartupRecoveryExpired(controller.signal);
          }
          const state = await loadRecoveredState(item.scope, {
            recoverySignal: controller.signal,
          });
          throwIfStartupRecoveryExpired(controller.signal);
          if (!state) corrupt();
          let remaining = 0;
          let deferred = 0;
          let papers = 0;
          for (const run of state.runs) {
            if (TERMINAL_RUN_STATUSES.has(run.status)) continue;
            // Reconciliation has tried each inactive pending intent with a configured
            // client. An ambiguous reply leaves the validated intent available for retry.
            if (!activeRuns.has(run.id) && hasPendingDocumentCommitIntent(state, run.id)) {
              deferred += 1;
            } else if (activeRuns.get(run.id)?.recoveringPaper) {
              rescheduledPaperRuns += 1;
              papers += 1;
            } else if (canRecoverPaper(run) && !hasPendingDocumentCommitIntent(state, run.id)) {
              deferredPaperRuns += 1;
              papers += 1;
            } else {
              remaining += 1;
            }
          }
          if (remaining > 0) {
            fail(
              "ANALYSIS_STARTUP_RECOVERY_INCOMPLETE",
              "Durable analysis startup recovery left a nonterminal run unresolved.",
              { status: 503 }
            );
          }
          if (item.nonterminalRuns > 0 || item.pendingDocumentIntents > 0) {
            recoveryScopeDigests.push(item.digest);
          }
          recoveredRuns += item.nonterminalRuns - deferred - papers;
          deferredOptionalDocumentRuns += deferred;
        }
        const after = await startupScopeInventory(controller.signal);
        if (
          after.length !== before.length ||
          after.some((item, index) => item.digest !== before[index].digest) ||
          after.some((item) =>
            item.nonterminalRuns !== item.pendingDocumentIntents + item.recoverablePaperRuns
          )
        ) {
          fail(
            "ANALYSIS_STARTUP_RECOVERY_INCOMPLETE",
            "Durable analysis state changed outside the bounded startup recovery authority.",
            { status: 503 }
          );
        }
        const unsigned = Object.freeze({
          schemaVersion: INTEGRATION_ANALYSIS_STARTUP_RECOVERY_SCHEMA_VERSION,
          owner: "aginti",
          beforeListen: true,
          performed: true,
          statePersistenceMode,
          scopeCount: before.length,
          nonterminalRunsObserved: before.reduce((total, item) => total + item.nonterminalRuns, 0),
          nonterminalRunsRecovered: recoveredRuns,
          nonterminalRunsRemaining: deferredOptionalDocumentRuns + rescheduledPaperRuns + deferredPaperRuns,
          deferredOptionalDocumentRuns,
          ...(rescheduledPaperRuns + deferredPaperRuns === 0 ? {} : { rescheduledPaperRuns, deferredPaperRuns }),
          pendingDocumentIntentsObserved: before.reduce(
            (total, item) => total + item.pendingDocumentIntents,
            0
          ),
          recoveryScopeDigests: Object.freeze(recoveryScopeDigests),
          bounded: true,
          timeoutMs,
        });
        startupRecoveryProof = Object.freeze({ ...unsigned, digest: contractDigest(unsigned) });
        return startupRecoveryProof;
      } catch (error) {
        if (controller.signal.aborted) startupRecoveryTimeout();
        throw error;
      } finally {
        clearTimeout(timer);
        startupRecoveryInProgress = false;
        if (startupRecoveryProof) pumpQueue();
        else {
          // A failed pre-listen audit must not dispatch model/network work.
          // The persisted checkpoint remains recoverable by a later startup.
          for (const entry of [...activeRuns.values()]) {
            if (entry.recoveringPaper && !existingRuns.has(entry.runId)) settleQueuedEntry(entry);
          }
          deferredPaperScopes.clear();
        }
      }
    });
    startupRecoveryPromise = operation.catch((error) => {
      startupRecoveryPromise = null;
      throw error;
    });
    return startupRecoveryPromise;
  }

  async function readState(scope, { create = false } = {}) {
    await ensureRoot();
    const locations = stateFilePaths(stateRoot, scope);
    let scopeStat = await assertDirectory(locations.scopeDirectory, { leaf: true, testOnly });
    if (!scopeStat) {
      if (!create) return null;
      let entries;
      try {
        entries = await fs.readdir(locations.scopesDirectory, { withFileTypes: true });
      } catch (error) {
        unavailable(error);
      }
      if (entries.length >= INTEGRATION_ANALYSIS_SESSION_LIMITS.maximumScopes) {
        conflict("ANALYSIS_SCOPE_CAPACITY_EXHAUSTED", "Analysis scope capacity is exhausted.");
      }
      return initialState(scope);
    }
    const named = await lstatOrNull(locations.stateFile);
    if (!named) corrupt();
    if (!named.isFile() || named.isSymbolicLink() || named.nlink !== 1) corrupt();
    let handle;
    try {
      handle = await fs.open(locations.stateFile, openFlags(fsConstants.O_RDONLY));
      await verifyRegularPrivateFile(handle, locations.stateFile);
      const text = await handle.readFile("utf8");
      if (byteLength(text) > INTEGRATION_ANALYSIS_SESSION_LIMITS.maximumStateBytes) corrupt();
      return parseStateEnvelope(text, scope, statePersistenceMode);
    } catch (error) {
      if (error instanceof IntegrationAnalysisSessionError) throw error;
      unavailable(error);
    } finally {
      await handle?.close().catch(() => {});
    }
  }

  async function writeState(scope, state) {
    const serializedState = serializeStateEnvelope(state, scope, statePersistenceMode);
    const locations = stateFilePaths(stateRoot, scope);
    await ensureRoot();
    const scopeDirectory = await assertDirectory(locations.scopeDirectory, { leaf: true, testOnly });
    if (!scopeDirectory) {
      const scopeId = path.basename(locations.scopeDirectory);
      const stagedDirectory = path.join(
        locations.scopesDirectory,
        `.scope.${scopeId}.${process.pid}.${crypto.randomBytes(12).toString("hex")}.tmp`
      );
      let published = false;
      try {
        await fs.mkdir(stagedDirectory, { mode: 0o700 });
        const stagedIdentity = await assertDirectory(stagedDirectory, { leaf: true, testOnly });
        if (!stagedIdentity) unavailable();
        const stagedState = path.join(stagedDirectory, "state.json");
        const stagedTemporary = path.join(
          stagedDirectory,
          `.state.${process.pid}.${crypto.randomBytes(12).toString("hex")}.tmp`
        );
        await atomicReplacePrivateIntegrationAnalysisStateFile(stagedState, serializedState, {
          temporaryPath: stagedTemporary,
        });
        await syncDirectory(stagedDirectory);
        if (await lstatOrNull(locations.scopeDirectory)) corrupt();
        await fs.rename(stagedDirectory, locations.scopeDirectory);
        published = true;
        const named = await assertDirectory(locations.scopeDirectory, { leaf: true, testOnly });
        if (!named || named.dev !== stagedIdentity.dev || named.ino !== stagedIdentity.ino) corrupt();
        await syncDirectory(locations.scopesDirectory);
      } catch (error) {
        if (!published) {
          await fs.rm(stagedDirectory, { recursive: true, force: true, maxRetries: 5, retryDelay: 10 }).catch(() => {});
          await syncDirectory(locations.scopesDirectory).catch(() => {});
        }
        if (error instanceof IntegrationAnalysisSessionError) throw error;
        unavailable(error);
      }
    } else {
      const temporary = path.join(
        locations.scopeDirectory,
        `.state.${process.pid}.${crypto.randomBytes(12).toString("hex")}.tmp`
      );
      await atomicReplacePrivateIntegrationAnalysisStateFile(locations.stateFile, serializedState, {
        temporaryPath: temporary,
      });
    }
    await pruneUnreferencedAttachmentBlobs(scope, state, stateRoot, { testOnly });
  }

  function closeOpenTools(run, createdAt, summary, eventType = "tool.failed") {
    const calls = new Map();
    for (const event of run.events) {
      if (!event.type.startsWith("tool.")) continue;
      const callId = event.payload.callId;
      const entry = calls.get(callId) || { started: false, terminal: false, label: "Python analysis" };
      if (event.type === "tool.started") {
        entry.started = true;
        entry.label = event.payload.publicLabel;
      }
      if (TOOL_TERMINAL_EVENT_TYPES.has(event.type)) entry.terminal = true;
      calls.set(callId, entry);
    }
    for (const [callId, state] of calls) {
      if (state.started && !state.terminal) {
        const tex = state.label === "TeX document compiler";
        const search = state.label === "Grounded search";
        const research = state.label === "Deep research";
        const publicSummary = tex
          ? eventType === "tool.completed"
            ? "TeX source and PDF compiled."
            : /cancelled/iu.test(summary)
              ? "TeX document compilation was cancelled."
              : "TeX document compilation did not complete."
          : search || research
            ? eventType === "tool.completed"
              ? research ? "Deep research report completed." : "Grounded sources retrieved."
              : /cancelled/iu.test(summary)
                ? research ? "Deep research was cancelled." : "Grounded search was cancelled."
                : research ? "Deep research did not complete." : "Grounded search did not complete."
            : summary;
        appendEvent(
          run,
          eventType,
          {
            callId,
            publicLabel: state.label,
            publicSummary,
            at: createdAt,
          },
          createdAt
        );
      }
    }
  }

  function completeRecoveredDocumentRun(state, run, completedAt) {
    const thread = state.threads.find((candidate) => candidate.id === run.threadId);
    if (!thread) corrupt();
    const fileBundle = state.documentCommitIntents.some(
      (intent) => intent.runId === run.id && isFileWorkerCommitIntent(intent)
    );
    const publicSummary = fileBundle ? "Verified files committed." : "TeX source and PDF compiled.";
    const successText = run.paperPlannerCheckpoint?.completionText ?? (fileBundle ? RECOVERED_FILE_SUCCESS_TEXT : RECOVERED_DOCUMENT_SUCCESS_TEXT);
    closeOpenTools(run, completedAt, publicSummary, "tool.completed");
    appendEvent(
      run,
      "plan.updated",
      { steps: planSteps("synthesizing").map((step) => ({ ...step, status: "completed" })) },
      completedAt
    );
    for (const chunk of outputChunks(successText)) {
      appendEvent(run, "output.delta", { text: chunk }, completedAt);
    }
    appendEvent(run, "output.completed", {}, completedAt);
    appendMessage(thread, {
      role: "assistant",
      content: successText,
      runId: run.id,
      createdAt: completedAt,
    });
    run.status = "completed";
    run.schedulingState = "terminal";
    run.completedAt = completedAt;
    run.output = successText;
    run.error = null;
    appendEvent(run, "run.completed", {}, completedAt);
    touchThread(thread, completedAt, { status: "idle", lastRunId: run.id });
  }

  function hasPendingDocumentCommitIntent(state, runId) {
    return state.documentCommitIntents.some((intent) => intent.runId === runId && intent.status === "pending");
  }

  function hasPendingOptionalDocumentWork(state, run) {
    return (
      !TERMINAL_RUN_STATUSES.has(run.status) &&
      hasPendingDocumentCommitIntent(state, run.id)
    );
  }

  function pendingOptionalDocumentRunCount(state) {
    return state.runs.filter((run) => hasPendingOptionalDocumentWork(state, run)).length;
  }

  function canRecoverPaper(run) {
    const checkpoint = run.paperPlannerCheckpoint;
    return fileCreationEnabled && analysisRunner.attestation?.sourcePaperAcquisitionConfigured === true &&
      checkpoint !== undefined && checkpoint.completionText === null && !checkpoint.continuationStarted &&
      checkpoint.recoveryAttempts < PAPER_RECOVERY_ATTEMPTS && run.cancelRequestedAt === null &&
      run.documentCompileIntent === undefined && run.filePublishIntent === undefined;
  }

  function paperResumeForRun(state, run) {
    const checkpoint = validatePaperCheckpoint(run.paperPlannerCheckpoint);
    resolvePaperSelection(state, run, checkpoint.selection);
    const source = checkpoint.currentSourceId === null ? null : state.artifacts.find(item =>
      item.id === checkpoint.currentSourceId && item.runId === run.id && item.kind === "sources");
    if (checkpoint.currentSourceId !== null && !source) corrupt();
    return Object.freeze({ selection: checkpoint.selection, additionalOutputs: checkpoint.additionalOutputs,
      report: checkpoint.report, sourceArtifact: source === null ? null : sanitizeIntegrationArtifact({
        id: source.groundedSearchSourceArtifactId, title: source.title, kind: source.kind, spec: source.spec,
      }) });
  }

  function paperQueueHasSpace(scopeKey) {
    return runQueue.length < INTEGRATION_ANALYSIS_SESSION_LIMITS.maximumQueuedPlannerRuns &&
      (scopeKey === undefined || runQueue.filter(entry => entry.scopeKey === scopeKey).length <
        INTEGRATION_ANALYSIS_SESSION_LIMITS.maximumQueuedPlannerRunsPerScope);
  }

  function recoverInterruptedRuns(state, scheduled) {
    let changed = false;
    const recoveredAt = timestamp();
    for (const run of state.runs) {
      if (TERMINAL_RUN_STATUSES.has(run.status) || activeRuns.has(run.id)) continue;
      // Older writers charged every queue reservation. While still queued, the
      // complete run ledger distinguishes the initial dispatch and actual resumes.
      if (run.status === "running" && run.schedulingState === "queued" && run.paperPlannerCheckpoint !== undefined) {
        const priorResumes = run.events.filter(event =>
          event.type === "run.status" && event.payload.status === "running").length - 1;
        if (run.paperPlannerCheckpoint.recoveryAttempts > priorResumes) {
          run.paperPlannerCheckpoint = { ...run.paperPlannerCheckpoint, recoveryAttempts: priorResumes };
        }
        run.schedulingState = "running";
        changed = true;
      }
      const documentIntents = state.documentCommitIntents.filter((intent) => intent.runId === run.id);
      if (
        documentIntents.length > 0 &&
        paperAcquisitionSatisfied(state, run) &&
        paperContinuationSatisfied(run) &&
        documentIntents.every((intent) => intent.status === "committed" && intent.eventsPublished === true)
      ) {
        completeRecoveredDocumentRun(state, run, recoveredAt);
        changed = true;
        continue;
      }
      if (documentIntents.some((intent) => intent.status === "pending")) {
        // Do not terminalize a crash-replayable paired document while its
        // workstation commit ACK is temporarily unavailable.
        // Scoped polling will retry reconciliation.
        continue;
      }
      if (canRecoverPaper(run)) {
        const scopeKey = scopeDigest(state.scope);
        if (closed || drainMode === "abort" || !paperQueueHasSpace(scopeKey)) {
          deferredPaperScopes.set(scopeKey, state.scope);
          continue;
        }
        paperResumeForRun(state, run); // Validate before reserving any executor.
        const entry = newScheduledEntry(state.scope, run.threadId, run.id, new AbortController());
        entry.recoveringPaper = true;
        entry.phase = "persisting-queued";
        activeRuns.set(run.id, entry);
        runQueue.push(entry);
        scheduled.push(entry);
        // The scheduler owns this reservation. Keep the last actual execution
        // phase on disk so a zero-attempt checkpoint remains readable on rollback.
        const previousEventCount = run.events.length;
        closeOpenTools(run, recoveredAt, "Paper download was interrupted and is queued to resume.");
        if (run.events.length !== previousEventCount) changed = true;
        continue;
      }
      closeOpenTools(run, recoveredAt, "Analysis execution was interrupted.");
      run.status = "failed";
      run.schedulingState = "terminal";
      run.completedAt = recoveredAt;
      run.error = {
        code: "RUN_INTERRUPTED",
        message: "Analysis was interrupted and can be resumed.",
      };
      appendEvent(run, "run.failed", {}, recoveredAt);
      changed = true;
    }
    if (changed) {
      for (const thread of state.threads) {
        const active = state.runs.some(
          (run) => run.threadId === thread.id && !TERMINAL_RUN_STATUSES.has(run.status)
        );
        if (!active && thread.status === "running") touchThread(thread, recoveredAt, { status: "idle" });
      }
    }
    return changed;
  }

  function needsCommitRecovery(state, intent) {
    if (intent.status !== "pending") return false;
    if (!(isFileWorkerCommitIntent(intent) ? fileWorkerClient : documentWorkerClient)) return false;
    const run = state.runs.find(candidate => candidate.id === intent.runId);
    // The live planner owns its authorize -> commit -> ACK sequence.
    if (run && !TERMINAL_RUN_STATUSES.has(run.status) && activeRuns.has(run.id)) return false;
    return !(run?.status === "cancelled" && state.documentDeletionIntents.some(
      deletion => deletion.reason === "cancelled-run" && deletion.runId === run.id
    ));
  }

  async function reconcileDocumentCommitIntents(scope, state, { signal, callWorker }) {
    let changed = false;
    const irrecoverableReceipts = new Set();
    const irrecoverableRefs = new Set();
    const terminalCommitLoss = (error) =>
      (error.status === 410 && error.workerCode === "ARTIFACT_CONTENT_GONE") ||
      (error.status === 409 && error.workerCode === "IDEMPOTENCY_CONFLICT");
    for (const intent of state.documentCommitIntents) {
      if (!needsCommitRecovery(state, intent)) continue;
      const fileWorkerIntent = isFileWorkerCommitIntent(intent);
      const workerClient = fileWorkerIntent ? fileWorkerClient : documentWorkerClient;
      try {
        const ack = await callWorker(() => workerClient.commitArtifacts(
          scopeWithRun(scope, intent.threadId, intent.runId),
          {
            receiptDigest: intent.receiptDigest,
            objects: fileWorkerIntent
              ? fileWorkerCommitObjects(intent.objects)
              : documentWorkerCommitObjects(intent.objects),
          },
          { signal }
        ));
        intent.status = "committed";
        intent.updatedAt = timestamp();
        intent.workerAckDigest = ack.digest;
        intent.committedAt = ack.committedAt;
        publishCommittedDocumentEvents(state, intent, timestamp());
        changed = true;
      } catch (error) {
        if (!(error instanceof IntegrationDocumentWorkerError) && !(error instanceof IntegrationFileWorkerError)) {
          throw error;
        }
        if (error.code === "ANALYSIS_CANCELLED") throw error;
        // Even a canonical NOT_FOUND can originate before authentication when the
        // commit route is unmounted. Only a tombstone or exact conflict settles loss.
        if (!terminalCommitLoss(error)) continue;
        irrecoverableReceipts.add(intent.receiptDigest);
        for (const object of intent.objects) irrecoverableRefs.add(object.ref);
        const failedAt = timestamp();
        const failedRun = state.runs.find((candidate) => candidate.id === intent.runId);
        if (failedRun && !TERMINAL_RUN_STATUSES.has(failedRun.status)) {
          const thread = state.threads.find((candidate) => candidate.id === failedRun.threadId);
          if (!thread) corrupt();
          closeOpenTools(
            failedRun,
            failedAt,
            fileWorkerIntent
              ? "Verified file publication could not be recovered."
              : "TeX document compilation could not be recovered."
          );
          failedRun.status = "failed";
          failedRun.schedulingState = "terminal";
          failedRun.completedAt = failedAt;
          failedRun.output = "";
          failedRun.error = {
            code: fileWorkerIntent ? "ANALYSIS_FILE_COMMIT_LOST" : "ANALYSIS_DOCUMENT_COMMIT_LOST",
            message: fileWorkerIntent
              ? "The workstation no longer has the staged file bundle. Resume this run to regenerate it."
              : "The workstation no longer has the staged document pair. Resume this run to regenerate it.",
          };
          appendEvent(failedRun, "run.failed", {}, failedAt);
          touchThread(thread, failedAt, { status: "idle", lastRunId: failedRun.id });
        }
        pendingDocumentArtifacts.delete(intent.runId);
        changed = true;
      }
    }
    if (irrecoverableReceipts.size > 0) {
      state.artifacts = state.artifacts.filter((artifact) => !irrecoverableRefs.has(artifact.workerRef));
      state.documentCommitIntents = state.documentCommitIntents.filter(
        (intent) => !irrecoverableReceipts.has(intent.receiptDigest)
      );
    }
    return changed;
  }

  function publishCommittedDocumentEvents(state, intent, createdAt) {
    if (intent.status !== "committed" || intent.eventsPublished) return false;
    const run = state.runs.find((candidate) => candidate.id === intent.runId);
    if (!run || TERMINAL_RUN_STATUSES.has(run.status)) return false;
    const records = intent.objects.map((object) =>
      state.artifacts.find((artifact) => artifact.workerRef === object.ref)
    );
    if (records.some((record) => !record)) corrupt();
    for (const record of records) {
      appendEvent(run, "artifact.created", {
        artifact: sanitizeIntegrationArtifact({
          id: record.id,
          title: record.title,
          kind: record.kind,
          spec: record.spec,
        }),
        receiptDigest: intent.receiptDigest,
      }, createdAt);
    }
    intent.eventsPublished = true;
    intent.updatedAt = createdAt;
    return true;
  }

  async function reconcileDocumentDeletionIntents(scope, state, { signal, callWorker }) {
    let changed = false;
    const exactManifestIsAbsent = async (intent) => {
      const workerClient = isFileWorkerDeletionIntent(intent) ? fileWorkerClient : documentWorkerClient;
      if (!workerClient) return false;
      let allObjectsAbsent = true;
      for (const object of intent.objects) {
        const artifact = state.artifacts.find((candidate) =>
          candidate.kind === "file" &&
          candidate.workerRef === object.ref &&
          candidate.runId === object.runId &&
          candidate.compileReceiptDigest === object.receiptDigest
        );
        if (!artifact) corrupt();
        let observation;
        try {
          observation = await callWorker(() => workerClient.content(
            Object.freeze({
              principalId: scope.principalId,
              browserSessionId: scope.browserSessionId,
              threadId: intent.threadId,
              runId: object.runId,
            }),
            Object.freeze({
              ref: object.ref,
              receiptDigest: object.receiptDigest,
              filename: artifact.spec.filename,
              mime: artifact.spec.mime,
              bytes: artifact.spec.bytes,
              sha256: artifact.spec.sha256,
              metadataOnly: true,
            }),
            { signal }
          ));
        } catch (error) {
          if (
            (error instanceof IntegrationDocumentWorkerError || error instanceof IntegrationFileWorkerError) &&
            error.retryable
          ) return false;
          throw error;
        }
        if (
          !new Set([404, 410]).has(observation.status) ||
          !new Set(["NOT_FOUND", "ARTIFACT_CONTENT_GONE"]).has(observation.workerCode)
        ) {
          allObjectsAbsent = false;
        }
      }
      return allObjectsAbsent;
    };
    for (const intent of state.documentDeletionIntents.filter(
      ({ status }) => !TERMINAL_DOCUMENT_DELETION_STATUSES.has(status)
    )) {
      const workerClient = isFileWorkerDeletionIntent(intent) ? fileWorkerClient : documentWorkerClient;
      if (!workerClient) continue;
      const workerScope = Object.freeze({
        principalId: scope.principalId,
        browserSessionId: scope.browserSessionId,
        threadId: intent.threadId,
      });
      try {
        if (intent.status === "pending") {
          const prepared = await callWorker(() => workerClient.deleteObjects(
            workerScope,
            {
              deletionId: intent.deletionId,
              phase: "prepare",
              objects: intent.objects,
            },
            { signal }
          ));
          intent.status = prepared.status === "committed" ? "committed" : "prepared";
          intent.updatedAt = timestamp();
          intent.workerAckDigest = prepared.digest;
          intent.tombstoneDigest = prepared.tombstoneDigest;
          intent.completedAt = prepared.completedAt;
          changed = true;
        }
        if (intent.status === "prepared") {
          const committed = await callWorker(() => workerClient.deleteObjects(
            workerScope,
            {
              deletionId: intent.deletionId,
              phase: "commit",
              objects: intent.objects,
            },
            { signal }
          ));
          if (committed.status !== "committed") {
            fail("ANALYSIS_DOCUMENT_WORKER_UNAVAILABLE", "Document deletion is still pending.", { status: 503 });
          }
          intent.status = "committed";
          intent.updatedAt = timestamp();
          intent.workerAckDigest = committed.digest;
          intent.tombstoneDigest = committed.tombstoneDigest;
          intent.completedAt = committed.completedAt;
          changed = true;
        }
      } catch (error) {
        if (!(error instanceof IntegrationDocumentWorkerError) && !(error instanceof IntegrationFileWorkerError)) {
          throw error;
        }
        if (
          (error.status === 404 && error.workerCode === "NOT_FOUND") ||
          (error.status === 410 && error.workerCode === "ARTIFACT_CONTENT_GONE")
        ) {
          // A generic delete 404/410 can describe only one missing member of a
          // multi-object manifest. It is never whole-manifest authority. Probe
          // every exact scoped ref before allowing cloud metadata removal.
          if (await exactManifestIsAbsent(intent)) {
            intent.status = "absent";
            intent.updatedAt = timestamp();
            intent.completedAt = intent.updatedAt;
            changed = true;
          }
        }
      }
    }
    const cancelledRunIds = new Set(
      state.documentDeletionIntents
        .filter((intent) => intent.reason === "cancelled-run")
        .map(({ runId }) => runId)
        .filter((runId) => {
          const intents = state.documentDeletionIntents.filter(
            (intent) => intent.reason === "cancelled-run" && intent.runId === runId
          );
          return intents.length > 0 && intents.every((intent) => TERMINAL_DOCUMENT_DELETION_STATUSES.has(intent.status));
        })
    );
    const cancelledCommitted = state.documentDeletionIntents.filter(
      (intent) => intent.reason === "cancelled-run" && cancelledRunIds.has(intent.runId)
    );
    if (cancelledCommitted.length > 0) {
      const refs = new Set(cancelledCommitted.flatMap((intent) => intent.objects.map(({ ref }) => ref)));
      const runIds = new Set(cancelledCommitted.map(({ runId }) => runId));
      state.artifacts = state.artifacts.filter((artifact) => !refs.has(artifact.workerRef));
      state.documentCommitIntents = state.documentCommitIntents.filter(
        (intent) => !runIds.has(intent.runId)
      );
      state.documentDeletionIntents = state.documentDeletionIntents.filter(
        (intent) => !cancelledCommitted.includes(intent)
      );
      for (const runId of runIds) pendingDocumentArtifacts.delete(runId);
      changed = true;
    }
    return changed;
  }

  async function loadRecoveredState(scope, { create = false, recoverySignal, locks } = {}) {
    let state = await readState(scope, { create });
    if (locks && state && (
      state.documentCommitIntents.some(intent => needsCommitRecovery(state, intent)) ||
      state.documentDeletionIntents.some(intent => !TERMINAL_DOCUMENT_DELETION_STATUSES.has(intent.status) &&
        (isFileWorkerDeletionIntent(intent) ? fileWorkerClient : documentWorkerClient))
    )) {
      // A waiting scope keeps its FIFO position, never a large parsed snapshot or
      // the writer. Only the recovery slot holder may park a snapshot across I/O.
      state = null;
      await locks.reserveRecovery();
      state = await readState(scope, { create });
    }
    const callWorker = locks?.callWorker ?? (request => request());
    deferredPaperScopes.delete(scopeDigest(scope));
    if (!state) return null;
    const reconciledDocuments = await reconcileDocumentCommitIntents(scope, state, {
      signal: recoverySignal, callWorker,
    });
    const scheduled = [];
    try {
      const recoveredRuns = recoverInterruptedRuns(state, scheduled);
      const reconciledDeletions = await reconcileDocumentDeletionIntents(scope, state, { signal: recoverySignal, callWorker });
      if (recoveredRuns || reconciledDocuments || reconciledDeletions) {
        state.revision += 1;
        await writeState(scope, state);
      } else {
        await pruneUnreferencedAttachmentBlobs(scope, state, stateRoot, { testOnly });
      }
    } catch (error) {
      for (const entry of scheduled) settleQueuedEntry(entry);
      throw error;
    }
    for (const entry of scheduled) entry.phase = "queued";
    pumpQueue();
    return state;
  }

  async function mutate(scope, task, { create = false, receipt = null } = {}) {
    return withStateWriter(scopeDigest(scope), async locks => {
      const identity = receipt
        ? normalizedMutationIdentity(scope, receipt.pathname, receipt.payload, receipt.context, {
            required: !testOnly,
          })
        : null;
      const state = await loadRecoveredState(scope, { create, locks });
      if (!state) return task(null);
      const outcome = await task(state);
      const receiptDeferred = outcome?.deferReceipt === true;
      if (identity && !receiptDeferred) {
        const response = projectedMutationResponse(
          scope,
          identity,
          receipt.payload,
          outcome?.receiptResult ?? outcome?.result
        );
        appendMutationReceipt(state, scope, identity, response, timestamp());
      }
      if (outcome?.changed === true || (identity && !receiptDeferred)) {
        state.revision += 1;
        await writeState(scope, state);
      }
      return outcome?.result;
    });
  }

  async function inspect(scope, task) {
    return withStateWriter(scopeDigest(scope), async locks => {
      const state = await loadRecoveredState(scope, { locks });
      return task(state);
    });
  }

  function findThread(state, threadId) {
    const id = validateIntegrationThreadId(threadId);
    const thread = state?.threads.find((item) => item.id === id);
    if (!thread) notFound("Thread");
    return thread;
  }

  function findRun(state, runId) {
    const id = validateIntegrationRunId(runId);
    const run = state?.runs.find((item) => item.id === id);
    if (!run) notFound("Run");
    return run;
  }

  function retainedAttachmentDescriptorsForRun(state, run) {
    const thread = findThread(state, run.threadId);
    const inputIndex = thread.messages.findIndex((message) => message.id === run.inputMessageId);
    if (inputIndex < 0 || thread.messages[inputIndex].role !== "user") corrupt();
    const inputMessage = thread.messages[inputIndex];
    let sourceMessage = (inputMessage.attachments?.length || 0) > 0 ? inputMessage : null;
    if (sourceMessage === null) {
      const lineageRunIds = lineageRunIdsForInput(state, run);
      sourceMessage = thread.messages
        .slice(0, inputIndex)
        .reverse()
        .find(
          (message) =>
            lineageRunIds.has(message.runId) &&
            message.role === "user" &&
            (message.attachments?.length || 0) > 0
        ) || null;
      if (
        sourceMessage === null &&
        thread.compaction?.activeImage &&
        lineageRunIds.has(thread.compaction.activeImage.runId)
      ) {
        sourceMessage = thread.compaction.activeImage;
      }
    }
    if (!sourceMessage) return Object.freeze([]);
    return Object.freeze(
      sourceMessage.attachments.map((attachment) => Object.freeze({ ...attachment }))
    );
  }

  function lineageRunIdsForInput(state, run) {
    return lineageRunIdsFromState(state, run);
  }

  function inputForRun(state, run) {
    const thread = findThread(state, run.threadId);
    const inputIndex = thread.messages.findIndex((message) => message.id === run.inputMessageId);
    if (inputIndex < 0 || thread.messages[inputIndex].role !== "user") corrupt();
    const inputMessage = thread.messages[inputIndex];
    const prompt = inputMessage.content;
    let excludedRetryRunId = null;
    if (run.previousRunId !== null) {
      const previous = findRun(state, run.previousRunId);
      const previousInput = thread.messages.find((message) => message.id === previous.inputMessageId);
      if (previousInput && previousInput.role !== "user") corrupt();
      if (
        previousInput &&
        new Set(["failed", "cancelled"]).has(previous.status) &&
        previousInput.content === prompt
      ) {
        excludedRetryRunId = previous.id;
      }
    }
    const lineageRunIds = lineageRunIdsForInput(state, run);
    const compactedMemory = (thread.compaction?.memory || []).filter(
      (message) => lineageRunIds.has(message.runId)
    );
    const modelMemory = compactedMemory.length <= 8
      ? compactedMemory
      : [...compactedMemory.slice(0, 4), ...compactedMemory.slice(-4)];
    const maximumRecentMessages = Math.max(
      0,
      INTEGRATION_ANALYSIS_SESSION_LIMITS.maximumConversationMessages - modelMemory.length
    );
    const preceding = thread.messages
      .slice(0, inputIndex)
      .filter((message) => lineageRunIds.has(message.runId))
      .filter((message) => message.runId !== excludedRetryRunId)
      .slice(-maximumRecentMessages);
    const priorArtifactContext = run.inference === undefined ? priorArtifactsForRun(state, run)
      : { artifacts: Object.freeze([]), messageBytes: 0 };
    const maximumConversationBytes = Math.min(
      INTEGRATION_ANALYSIS_SESSION_LIMITS.maximumConversationBytes,
      Math.max(
        0,
        INTEGRATION_ANALYSIS_SESSION_LIMITS.maximumPriorContextBytes - priorArtifactContext.messageBytes
      )
    );
    const selected = [];
    let totalBytes = 0;
    const candidates = [...modelMemory, ...preceding];
    for (let index = candidates.length - 1; index >= 0; index -= 1) {
      const message = candidates[index];
      const content = clipUtf8(message.content, INTEGRATION_ANALYSIS_SESSION_LIMITS.maximumConversationMessageBytes);
      const bytes = byteLength(content);
      if (totalBytes + bytes > maximumConversationBytes) continue;
      selected.unshift(Object.freeze({ role: message.role, content }));
      totalBytes += bytes;
    }
    const retainedAttachments = run.inference === undefined || run.inference.vision === true
      ? retainedAttachmentDescriptorsForRun(state, run) : [];
    return Object.freeze({
      prompt,
      conversation: Object.freeze(selected),
      priorArtifacts: priorArtifactContext.artifacts,
      ...(run.inference === undefined ? {} : { inference: validateIntegrationInference(run.inference) }),
      ...(retainedAttachments.length === 0
        ? {}
        : { retainedAttachments }),
      ...(run.search === undefined ? {} : { search: validateIntegrationSearch(run.search) }),
      ...(run.searchQueryFragments === undefined ? {} : { searchQueryFragments: run.searchQueryFragments }),
    });
  }

  function revisionLineageForRun(state, run, input) {
    const lineage = latestCommittedDocumentSourceLineage(state, run);
    const allowImplicitReference = lineage !== null &&
      immediatelyPrecedingCompletedRunId(state, run) === lineage.sourceRunId;
    const preferPriorArtifacts =
      lineage !== null &&
      !allowImplicitReference &&
      input.priorArtifacts.length > 0 &&
      isIntegrationPriorArtifactDocumentConversion(input.prompt);
    const strictContext = lineage === null
      ? false
      : Object.freeze({
          active: true,
          allowImplicitReference,
          preferPriorArtifacts,
          minimumFigureCount: 0,
        });
    const revision = isIntegrationDocumentArtifactRevision(input.prompt, input.conversation, strictContext);
    if (
      lineage !== null &&
      !allowImplicitReference &&
      !preferPriorArtifacts &&
      !revision &&
      isIntegrationDocumentArtifactRevision(input.prompt, input.conversation, true)
    ) {
      fail(
        "ANALYSIS_DOCUMENT_TARGET_REQUIRED",
        "A bare document reference is ambiguous after an intervening completed non-document run.",
        { status: 409 }
      );
    }
    if (!revision) return null;
    if (!lineage) {
      fail(
        "ANALYSIS_DOCUMENT_SOURCE_REQUIRED",
        "No committed TeX source exists in this run's server-owned prior-thread ancestry.",
        { status: 409 }
      );
    }
    return lineage;
  }

  function cleanupRevisionContent(content) {
    try {
      content?.cleanup?.();
    } catch {
      // Cleanup is best-effort and must never replace the typed source result.
    }
  }

  async function fetchRevisionSource(scope, threadId, lineage, signal) {
    if (!documentWorkerClient) {
      fail("ANALYSIS_DOCUMENT_SOURCE_UNAVAILABLE", "The private workstation document source is unavailable.", {
        status: 503,
      });
    }
    if (
      lineage.sourceBytes < 1 ||
      lineage.sourceBytes > INTEGRATION_DOCUMENT_WORKER_LIMITS.maximumSourceBytes
    ) {
      fail("ANALYSIS_DOCUMENT_SOURCE_INTEGRITY_FAILED", "The prior TeX source length is invalid.", {
        status: 502,
      });
    }
    let content;
    try {
      content = await documentWorkerClient.content(
        scopeWithRun(scope, threadId, lineage.sourceRunId),
        {
          ref: lineage.workerRef,
          receiptDigest: lineage.receiptDigest,
          filename: lineage.filename,
          mime: "application/x-tex",
          bytes: lineage.sourceBytes,
          sha256: lineage.sourceSha256,
          metadataOnly: false,
        },
        { signal }
      );
    } catch (error) {
      if (error instanceof IntegrationDocumentWorkerError) {
        if (error.code === "ANALYSIS_CANCELLED") throw error;
        if (error.code === "ANALYSIS_DOCUMENT_WORKER_UNAVAILABLE") {
          fail("ANALYSIS_DOCUMENT_SOURCE_UNAVAILABLE", "The private workstation document source is unavailable.", {
            status: 503,
            cause: error,
          });
        }
        fail("ANALYSIS_DOCUMENT_SOURCE_INTEGRITY_FAILED", "The prior TeX source response was invalid.", {
          status: 502,
          cause: error,
        });
      }
      if (signal?.aborted) {
        fail("ANALYSIS_CANCELLED", "Document revision source retrieval was cancelled.", {
          status: 499,
          cause: signal.reason || error,
        });
      }
      fail("ANALYSIS_DOCUMENT_SOURCE_UNAVAILABLE", "The private workstation document source is unavailable.", {
        status: 503,
        cause: error,
      });
    }
    if (content.status === 404 || content.status === 410) {
      cleanupRevisionContent(content);
      fail("ANALYSIS_DOCUMENT_SOURCE_GONE", "The prior committed TeX source no longer exists.", {
        status: content.status,
      });
    }
    if (
      content.status !== 200 ||
      content.metadataOnly !== false ||
      content.start !== 0 ||
      content.end !== lineage.sourceBytes - 1 ||
      content.selectedBytes !== lineage.sourceBytes ||
      content.totalBytes !== lineage.sourceBytes ||
      content.sha256 !== lineage.sourceSha256 ||
      content.filename !== lineage.filename ||
      !content.body ||
      typeof content.body.getReader !== "function" ||
      typeof content.cleanup !== "function"
    ) {
      cleanupRevisionContent(content);
      fail("ANALYSIS_DOCUMENT_SOURCE_INTEGRITY_FAILED", "The prior TeX source metadata was invalid.", {
        status: 502,
      });
    }
    let bytes = null;
    let reader = null;
    let offset = 0;
    let complete = false;
    try {
      bytes = Buffer.alloc(lineage.sourceBytes);
      const hash = crypto.createHash("sha256");
      try {
        reader = content.body.getReader();
      } catch (error) {
        fail("ANALYSIS_DOCUMENT_SOURCE_INTEGRITY_FAILED", "The prior TeX source stream was unavailable.", {
          status: 502,
          cause: error,
        });
      }
      for (;;) {
        if (signal?.aborted) throw signal.reason || new Error("document revision source cancelled");
        const chunk = await reader.read();
        if (chunk.done) break;
        if (!(chunk.value instanceof Uint8Array) || chunk.value.byteLength < 1) {
          fail("ANALYSIS_DOCUMENT_SOURCE_INTEGRITY_FAILED", "The prior TeX source stream was invalid.", {
            status: 502,
          });
        }
        if (offset + chunk.value.byteLength > bytes.byteLength) {
          fail("ANALYSIS_DOCUMENT_SOURCE_INTEGRITY_FAILED", "The prior TeX source exceeded its exact length.", {
            status: 502,
          });
        }
        const view = Buffer.from(chunk.value.buffer, chunk.value.byteOffset, chunk.value.byteLength);
        hash.update(view);
        view.copy(bytes, offset);
        offset += view.byteLength;
        try {
          chunk.value.fill(0);
        } catch {
          // The response chunk is not owned by the session service.
        }
      }
      if (offset !== bytes.byteLength || hash.digest("hex") !== lineage.sourceSha256) {
        fail("ANALYSIS_DOCUMENT_SOURCE_INTEGRITY_FAILED", "The prior TeX source failed exact integrity validation.", {
          status: 502,
        });
      }
      let source;
      try {
        source = FATAL_UTF8_DECODER.decode(bytes);
      } catch (error) {
        fail("ANALYSIS_DOCUMENT_SOURCE_INTEGRITY_FAILED", "The prior TeX source was not valid UTF-8.", {
          status: 502,
          cause: error,
        });
      }
      if (!source.isWellFormed() || Buffer.byteLength(source, "utf8") !== lineage.sourceBytes) {
        fail("ANALYSIS_DOCUMENT_SOURCE_INTEGRITY_FAILED", "The prior TeX source failed UTF-8 validation.", {
          status: 502,
        });
      }
      let verifiedFigureCount;
      try {
        verifiedFigureCount = inspectIntegrationDocumentCompileRequirements(source, {
          schemaVersion: INTEGRATION_DOCUMENT_COMPILE_REQUIREMENTS_SCHEMA_VERSION,
          profile: "self-contained-tex-v1",
          minimumFigureCount: 0,
        }).verifiedFigureCount;
      } catch (error) {
        fail("ANALYSIS_DOCUMENT_SOURCE_INTEGRITY_FAILED", "The prior TeX source figure structure was invalid.", {
          status: 502,
          cause: error,
        });
      }
      complete = true;
      return Object.freeze({
        priorDocument: Object.freeze({
          schemaVersion: INTEGRATION_DOCUMENT_REVISION_SOURCE_SCHEMA_VERSION,
          sourceRunId: lineage.sourceRunId,
          receiptDigest: lineage.receiptDigest,
          filename: lineage.filename,
          sourceBytes: lineage.sourceBytes,
          sourceSha256: lineage.sourceSha256,
          verifiedFigureCount,
          source,
        }),
        dispose() {
          bytes.fill(0);
        },
      });
    } catch (error) {
      if (error instanceof IntegrationAnalysisSessionError) throw error;
      if (signal?.aborted) {
        fail("ANALYSIS_CANCELLED", "Document revision source retrieval was cancelled.", {
          status: 499,
          cause: signal.reason || error,
        });
      }
      fail("ANALYSIS_DOCUMENT_SOURCE_UNAVAILABLE", "The private workstation document source stream failed.", {
        status: 503,
        cause: error,
      });
    } finally {
      if (!complete) {
        bytes?.fill(0);
        if (reader) await reader.cancel(new Error("document revision source incomplete")).catch(() => {});
      }
      try {
        reader?.releaseLock?.();
      } catch {
        // A disturbed stream must not replace the typed source outcome.
      }
      cleanupRevisionContent(content);
    }
  }

  function planSteps(phase, failed = false) {
    const order = ["planning", "executing", "synthesizing"];
    const activeIndex = order.indexOf(phase);
    const labels = ["Plan the response", "Run bounded analysis", "Prepare the answer"];
    return labels.map((label, index) => Object.freeze({
      id: `analysis-step-${index + 1}`,
      label,
      status: failed && index === Math.max(0, activeIndex)
        ? "failed"
        : index < activeIndex
          ? "completed"
          : index === activeIndex
            ? "in_progress"
            : "pending",
    }));
  }

  function normalizeProgress(value) {
    const progress = exact(
      value,
      [
        "phase",
        "toolCallsCompleted",
        "toolName",
        "toolCallNumber",
        "executionState",
        "executionSucceeded",
        "artifactCount",
      ],
      ["phase", "toolCallsCompleted"],
      "analysis progress"
    );
    if (!["planning", "executing", "synthesizing"].includes(progress.phase)) {
      fail("ANALYSIS_RUNNER_PROTOCOL_INVALID", "Analysis progress phase is invalid.", { status: 502 });
    }
    integrationBoundedInteger(progress.toolCallsCompleted, "analysis progress toolCallsCompleted", {
      maximum: INTEGRATION_ANALYSIS_MAX_TOOL_CALLS,
    });
    if (progress.toolCallNumber !== undefined) {
      integrationBoundedInteger(progress.toolCallNumber, "analysis progress toolCallNumber", {
        minimum: 1,
        maximum: INTEGRATION_ANALYSIS_MAX_TOOL_CALLS,
      });
    }
    if (
      progress.toolName !== undefined &&
      !new Set([
        "execute_python_analysis",
        INTEGRATION_DOCUMENT_WORKER_TOOL_NAME,
        INTEGRATION_FILE_WORKER_TOOL_NAME,
        INTEGRATION_PAPER_ACQUISITION_TOOL_NAME,
        INTEGRATION_GROUNDED_SEARCH_TOOL_NAME,
        INTEGRATION_DEEP_RESEARCH_TOOL_NAME,
      ]).has(progress.toolName)
    ) {
      fail("ANALYSIS_RUNNER_PROTOCOL_INVALID", "Analysis progress tool is invalid.", { status: 502 });
    }
    if (progress.executionState !== undefined && !EXECUTION_STATES.has(progress.executionState)) {
      fail("ANALYSIS_RUNNER_PROTOCOL_INVALID", "Analysis execution state is invalid.", { status: 502 });
    }
    if (progress.executionSucceeded !== undefined && typeof progress.executionSucceeded !== "boolean") {
      fail("ANALYSIS_RUNNER_PROTOCOL_INVALID", "Analysis execution outcome is invalid.", { status: 502 });
    }
    if (progress.artifactCount !== undefined) {
      integrationBoundedInteger(progress.artifactCount, "analysis progress artifactCount", {
        maximum: INTEGRATION_ANALYSIS_SESSION_LIMITS.maximumArtifactsPerRun,
      });
    }
    return progress;
  }

  function callIdForProgress(progress) {
    const number = Number(progress.toolCallNumber || Math.max(1, progress.toolCallsCompleted || 1));
    const prefix = progress.toolName === INTEGRATION_DOCUMENT_WORKER_TOOL_NAME
      ? "tex-document"
      : progress.toolName === INTEGRATION_FILE_WORKER_TOOL_NAME
        ? "file-artifact"
      : progress.toolName === INTEGRATION_PAPER_ACQUISITION_TOOL_NAME
        ? "source-paper"
      : progress.toolName === INTEGRATION_GROUNDED_SEARCH_TOOL_NAME
        ? "grounded-search"
      : progress.toolName === INTEGRATION_DEEP_RESEARCH_TOOL_NAME
        ? "deep-research"
        : "analysis";
    return `${prefix}-${Math.min(INTEGRATION_ANALYSIS_MAX_TOOL_CALLS, Math.max(1, number))}`;
  }

  function toolPresentation(toolName, executionState = "running") {
    if (toolName === INTEGRATION_PAPER_ACQUISITION_TOOL_NAME) {
      const terminalSuccess = ["succeeded", "completed"].includes(executionState);
      const terminalFailure = ["failed", "timed_out", "cancelled", "worker_error", "artifact_invalid"].includes(executionState);
      return Object.freeze({ label: "Paper download", terminalSuccess, terminalFailure,
        summary: terminalSuccess ? "Original source PDF retrieved and committed."
          : terminalFailure ? "Paper download did not complete." : "Retrieving the selected source PDF." });
    }
    const tex = toolName === INTEGRATION_DOCUMENT_WORKER_TOOL_NAME;
    const file = toolName === INTEGRATION_FILE_WORKER_TOOL_NAME;
    const search = toolName === INTEGRATION_GROUNDED_SEARCH_TOOL_NAME;
    const research = toolName === INTEGRATION_DEEP_RESEARCH_TOOL_NAME;
    const terminalSuccess = new Set(["succeeded", "completed"]).has(executionState);
    const terminalFailure = new Set([
      "failed",
      "timed_out",
      "output_limited",
      "cancelled",
      "sandbox_error",
      "artifact_invalid",
      "termination_unproven",
      "worker_error",
    ]).has(executionState);
    return Object.freeze({
      label: tex ? "TeX document compiler" : file ? "Verified file builder" : search ? "Grounded search" : research ? "Deep research" : "Python analysis",
      terminalSuccess,
      terminalFailure,
      summary: terminalSuccess
        ? tex ? "TeX source and PDF compiled." : file ? "Verified files committed." : search ? "Grounded sources retrieved." : research ? "Deep research report completed." : "Bounded Python analysis completed."
        : terminalFailure
          ? tex ? "TeX document compilation did not complete." : file ? "Verified file creation did not complete." : search ? "Grounded search did not complete." : research ? "Deep research did not complete." : "Bounded Python analysis did not complete."
          : new Set(["starting", "queued"]).has(executionState)
            ? tex ? "TeX document compilation is preparing." : file ? "Verified file creation is preparing." : search ? "Grounded search is preparing." : research ? "Deep research is preparing." : "Bounded Python analysis is preparing."
            : tex ? "TeX document compilation is running." : file ? "Verified files are being sealed locally." : search ? "Grounded search is running." : research ? "Deep research is running." : "Bounded Python analysis is running.",
    });
  }

  function toolEventState(run, callId) {
    const events = run.events.filter((event) => event.type.startsWith("tool.") && event.payload.callId === callId);
    return Object.freeze({
      started: events.some((event) => event.type === "tool.started"),
      terminal: events.some((event) => TOOL_TERMINAL_EVENT_TYPES.has(event.type)),
      lastState: events.at(-1)?.payload?.publicSummary || "",
    });
  }

  async function recordProgress(scope, runId, rawProgress) {
    const progress = normalizeProgress(rawProgress);
    await mutate(scope, (state) => {
      const run = findRun(state, runId);
      if (TERMINAL_RUN_STATUSES.has(run.status)) return { changed: false, result: null };
      const createdAt = timestamp();
      if (progress.phase === "planning") {
        const payload = { steps: planSteps("planning") };
        const previous = run.events.at(-1);
        if (previous?.type !== "plan.updated" || contractDigest(previous.payload) !== contractDigest(payload)) {
          appendEvent(run, "plan.updated", payload, createdAt);
          return { changed: true, result: null };
        }
        return { changed: false, result: null };
      }
      if (progress.phase === "executing") {
        const recoveryAttempt = progress.toolName === INTEGRATION_PAPER_ACQUISITION_TOOL_NAME
          ? run.paperPlannerCheckpoint?.recoveryAttempts ?? 0 : 0;
        const callId = callIdForProgress(progress) + (recoveryAttempt > 0 ? `-recovery-${recoveryAttempt}` : "");
        const existing = toolEventState(run, callId);
        const executionState = String(progress.executionState || "running");
        const presentation = toolPresentation(progress.toolName, executionState);
        const { terminalSuccess, terminalFailure } = presentation;
        const publicSummary = presentation.summary;
        if (!existing.started) {
          appendEvent(
            run,
            "tool.started",
            { callId, publicLabel: presentation.label, publicSummary, at: createdAt },
            createdAt
          );
          if (terminalSuccess || terminalFailure) {
            appendEvent(
              run,
              terminalSuccess ? "tool.completed" : "tool.failed",
              { callId, publicLabel: presentation.label, publicSummary, at: createdAt },
              createdAt
            );
          }
        } else if (!existing.terminal && terminalSuccess) {
          appendEvent(
            run,
            "tool.completed",
            { callId, publicLabel: presentation.label, publicSummary, at: createdAt },
            createdAt
          );
        } else if (!existing.terminal && terminalFailure) {
          appendEvent(
            run,
            "tool.failed",
            { callId, publicLabel: presentation.label, publicSummary, at: createdAt },
            createdAt
          );
        } else if (!existing.terminal && existing.lastState !== publicSummary) {
          appendEvent(
            run,
            "tool.progress",
            { callId, publicLabel: presentation.label, publicSummary, at: createdAt },
            createdAt
          );
        } else {
          return { changed: false, result: null };
        }
        return { changed: true, result: null };
      }
      const openCalls = new Set(
        run.events
          .filter((event) => event.type === "tool.started")
          .map((event) => event.payload.callId)
      );
      for (const event of run.events) {
        if (TOOL_TERMINAL_EVENT_TYPES.has(event.type)) openCalls.delete(event.payload.callId);
      }
      for (const callId of openCalls) {
        const started = run.events.find((event) => event.type === "tool.started" && event.payload.callId === callId);
        const tex = started?.payload?.publicLabel === "TeX document compiler";
        const file = started?.payload?.publicLabel === "Verified file builder";
        appendEvent(
          run,
          "tool.completed",
          {
            callId,
            publicLabel: tex ? "TeX document compiler" : file ? "Verified file builder" : "Python analysis",
            publicSummary: tex ? "TeX source and PDF compiled." : file ? "Verified files committed." : "Bounded Python analysis completed.",
            at: createdAt,
          },
          createdAt
        );
      }
      const payload = { steps: planSteps("synthesizing") };
      appendEvent(run, "plan.updated", payload, createdAt);
      return { changed: true, result: null };
    });
  }

  function normalizeOwnedArtifact(value, scope, threadId, runId) {
    const source = sanitizeIntegrationArtifact(value);
    const id = `art_${contractDigest({
      schemaVersion: INTEGRATION_ANALYSIS_SESSION_SCHEMA_VERSION,
      principalId: scope.principalId,
      browserSessionId: scope.browserSessionId,
      threadId,
      runId,
      source,
    })}`;
    return sanitizeIntegrationArtifact({ ...source, id });
  }

  async function recordArtifact(scope, threadId, runId, rawArtifact, revisionLineage = null) {
    const privateFile = inspectIntegrationDocumentWorkerFileArtifact(rawArtifact);
    const privateBundleFile = inspectIntegrationFileWorkerArtifact(rawArtifact);
    const sourceArtifact = sanitizeIntegrationArtifact(rawArtifact);
    const artifact = normalizeOwnedArtifact(sourceArtifact, scope, threadId, runId);
    if (artifact.kind === "file") {
      if (!privateFile && !privateBundleFile) {
        fail("ANALYSIS_FILE_ARTIFACT_UNSEALED", "File artifacts must originate from the bound workstation worker.", {
          status: 502,
        });
      }
      if (privateBundleFile) {
        if (
          privateBundleFile.scope.principalId !== scope.principalId ||
          privateBundleFile.scope.browserSessionId !== scope.browserSessionId ||
          privateBundleFile.scope.threadId !== threadId ||
          privateBundleFile.scope.runId !== runId
        ) {
          fail("ANALYSIS_FILE_ARTIFACT_INVALID", "File worker scope disagrees with the active run.", {
            status: 502,
          });
        }
        const pending = pendingDocumentArtifacts.get(runId) || new Map();
        const key = `file:${privateBundleFile.index}`;
        const prior = pending.get(key);
        if (prior && prior.artifact.id !== artifact.id) {
          fail("ANALYSIS_FILE_ARTIFACT_INVALID", "File worker emitted conflicting artifacts for one index.", {
            status: 502,
          });
        }
        pending.set(key, Object.freeze({ artifact, privateFile: privateBundleFile }));
        pendingDocumentArtifacts.set(runId, pending);
        if (pending.size < privateBundleFile.receipt.fileCount) return artifact;
        const bundle = [...pending.values()].sort((left, right) => left.privateFile.index - right.privateFile.index);
        if (
          bundle.length !== privateBundleFile.receipt.fileCount ||
          bundle.some(({ privateFile: metadata }, index) => (
            metadata.index !== index || metadata.receipt.digest !== privateBundleFile.receipt.digest ||
            metadata.profile !== privateBundleFile.profile
          ))
        ) {
          fail("ANALYSIS_FILE_ARTIFACT_INVALID", "File worker artifacts are not one receipt-bound bundle.", {
            status: 502,
          });
        }
        const stored = await mutate(scope, (state) => {
          const run = findRun(state, runId);
          if (run.threadId !== threadId) notFound("Run");
          if (TERMINAL_RUN_STATUSES.has(run.status)) {
            fail("ANALYSIS_CANCELLED", "File capture lost its active run authority.", { status: 499 });
          }
          if (privateBundleFile.profile === "acquired-paper-v1" &&
              !paperReceiptMatchesIntent(privateBundleFile.receipt, run.paperAcquisitionIntent)) {
            fail("ANALYSIS_PAPER_AUTHORITY_INVALID", "Paper capture lacks its durable selected-source operation.", { status: 409 });
          }
          const existing = bundle.map(({ artifact: candidate }) => state.artifacts.find((item) => item.id === candidate.id));
          if (existing.every(Boolean)) return { changed: false, result: ownedArtifact(existing.at(-1)) };
          if (existing.some(Boolean)) corrupt();
          const count = state.artifacts.filter((item) => item.runId === runId).length;
          if (
            count > INTEGRATION_ANALYSIS_SESSION_LIMITS.maximumArtifactsPerRun - bundle.length ||
            state.artifacts.length > INTEGRATION_ANALYSIS_SESSION_LIMITS.maximumArtifactsPerScope - bundle.length ||
            state.documentCommitIntents.length >= INTEGRATION_ANALYSIS_SESSION_LIMITS.maximumArtifactsPerScope / 2
          ) fail("ANALYSIS_ARTIFACT_CAPACITY_EXHAUSTED", "Run artifact capacity is exhausted.", { status: 409 });
          const createdAt = timestamp();
          const records = bundle.map(({ artifact: candidate, privateFile: metadata }) => ({
            ...candidate,
            workerRef: metadata.workerRef,
            compileReceiptDigest: metadata.receipt.digest,
            workerProfile: metadata.profile,
            bundleIndex: metadata.index,
            ...(metadata.profile === "acquired-paper-v1" ? { paperReceipt: metadata.receipt } : {}),
            principalId: scope.principalId,
            browserSessionId: scope.browserSessionId,
            browserSessionPolicy: "same-browser-session",
            threadId,
            runId,
            createdAt,
          }));
          const objects = records.map((record) => Object.freeze({
            ref: record.workerRef,
            index: record.bundleIndex,
            filename: record.spec.filename,
            bytes: record.spec.bytes,
            sha256: record.spec.sha256,
          }));
          const workerObjects = objects.map(({ ref, index, sha256 }) => Object.freeze({ ref, index, sha256 }));
          state.artifacts.push(...records);
          state.documentCommitIntents.push({
            schemaVersion: FILE_COMMIT_INTENT_SCHEMA_VERSION,
            receiptDigest: privateBundleFile.receipt.digest,
            threadId,
            runId,
            status: "pending",
            createdAt,
            updatedAt: createdAt,
            objects,
            manifestDigest: fileWorkerManifestDigest(workerObjects),
            workerAckDigest: null,
            committedAt: null,
            eventsPublished: false,
          });
          return { changed: true, result: ownedArtifact(records.at(-1)) };
        });
        pendingDocumentArtifacts.delete(runId);
        return stored;
      }
      if (
        privateFile.scope.principalId !== scope.principalId ||
        privateFile.scope.browserSessionId !== scope.browserSessionId ||
        privateFile.scope.threadId !== threadId ||
        privateFile.scope.runId !== runId
      ) {
        fail("ANALYSIS_FILE_ARTIFACT_INVALID", "File artifact worker scope disagrees with the active run.", {
          status: 502,
        });
      }
      const pending = pendingDocumentArtifacts.get(runId) || new Map();
      const prior = pending.get(privateFile.role);
      if (prior && prior.artifact.id !== artifact.id) {
        fail("ANALYSIS_FILE_ARTIFACT_INVALID", "Document worker emitted conflicting artifacts for one role.", {
          status: 502,
        });
      }
      pending.set(privateFile.role, Object.freeze({ artifact, privateFile }));
      pendingDocumentArtifacts.set(runId, pending);
      if (pending.size < 2) return artifact;
      const source = pending.get("source");
      const pdf = pending.get("pdf");
      if (
        !source ||
        !pdf ||
        source.privateFile.receipt.digest !== pdf.privateFile.receipt.digest ||
        source.artifact.spec.sha256 !== pdf.privateFile.receipt.sourceSha256 ||
        pdf.artifact.spec.sha256 !== source.privateFile.receipt.pdfSha256
      ) {
        fail("ANALYSIS_FILE_ARTIFACT_INVALID", "Document worker artifacts are not one receipt-bound pair.", {
          status: 502,
        });
      }
      const pair = [source, pdf];
      const stored = await mutate(scope, async (state) => {
        const run = findRun(state, runId);
        if (run.threadId !== threadId) notFound("Run");
        if (TERMINAL_RUN_STATUSES.has(run.status)) {
          fail("ANALYSIS_CANCELLED", "Document capture lost its active run authority.", { status: 499 });
        }
        const existingPair = pair.map(({ artifact: candidate }) =>
          state.artifacts.find((item) => item.id === candidate.id)
        );
        if (existingPair.every(Boolean)) return { changed: false, result: ownedArtifact(existingPair[1]) };
        if (existingPair.some(Boolean)) corrupt();
        const count = state.artifacts.filter((item) => item.runId === runId).length;
        if (
          count > INTEGRATION_ANALYSIS_SESSION_LIMITS.maximumArtifactsPerRun - 2 ||
          state.artifacts.length > INTEGRATION_ANALYSIS_SESSION_LIMITS.maximumArtifactsPerScope - 2 ||
          state.documentCommitIntents.length >= INTEGRATION_ANALYSIS_SESSION_LIMITS.maximumArtifactsPerScope / 2
        ) {
          fail("ANALYSIS_ARTIFACT_CAPACITY_EXHAUSTED", "Run artifact capacity is exhausted.", { status: 409 });
        }
        const createdAt = timestamp();
        const expectedRevisionLineage = latestCommittedDocumentSourceLineage(state, run);
        if (
          revisionLineage !== null &&
          (expectedRevisionLineage === null || canonicalJson(revisionLineage) !== canonicalJson(expectedRevisionLineage))
        ) {
          fail(
            "ANALYSIS_DOCUMENT_SOURCE_INVALID",
            "Document revision lineage disagrees with the server-owned prior-run ancestry.",
            { status: 500 }
          );
        }
        const records = pair.map(({ artifact: candidate, privateFile: metadata }) => ({
          ...candidate,
          workerRef: metadata.workerRef,
          compileReceiptDigest: metadata.receipt.digest,
          documentRole: metadata.role,
          companionSha256: metadata.role === "source" ? metadata.receipt.pdfSha256 : metadata.receipt.sourceSha256,
          principalId: scope.principalId,
          browserSessionId: scope.browserSessionId,
          browserSessionPolicy: "same-browser-session",
          threadId,
          runId,
          createdAt,
        }));
        const objects = records.map((record) => Object.freeze({
          ref: record.workerRef,
          role: record.documentRole,
          filename: record.spec.filename,
          bytes: record.spec.bytes,
          sha256: record.spec.sha256,
        }));
        const receiptDigest = records[0].compileReceiptDigest;
        state.artifacts.push(...records);
        state.documentCommitIntents.push({
          schemaVersion: DOCUMENT_COMMIT_INTENT_SCHEMA_VERSION,
          receiptDigest,
          threadId,
          runId,
          status: "pending",
          createdAt,
          updatedAt: createdAt,
          objects,
          manifestDigest: contractDigest({
            schemaVersion: DOCUMENT_COMMIT_INTENT_MANIFEST_SCHEMA_VERSION,
            objects,
          }),
          workerAckDigest: null,
          committedAt: null,
          eventsPublished: false,
          revisionOf: revisionLineage,
        });
        return { changed: true, result: ownedArtifact(records[1]) };
      });
      pendingDocumentArtifacts.delete(runId);
      return stored;
    }
    return await mutate(scope, async (state) => {
      const run = findRun(state, runId);
      if (run.threadId !== threadId) notFound("Run");
      if (TERMINAL_RUN_STATUSES.has(run.status)) return { changed: false, result: artifact };
      const existing = state.artifacts.find((item) => item.id === artifact.id);
      if (existing) return { changed: false, result: ownedArtifact(existing) };
      const count = state.artifacts.filter((item) => item.runId === runId).length;
      if (
        count >= INTEGRATION_ANALYSIS_SESSION_LIMITS.maximumArtifactsPerRun ||
        state.artifacts.length >= INTEGRATION_ANALYSIS_SESSION_LIMITS.maximumArtifactsPerScope
      ) {
        fail("ANALYSIS_ARTIFACT_CAPACITY_EXHAUSTED", "Run artifact capacity is exhausted.", { status: 409 });
      }
      const createdAt = timestamp();
      let groundedSearchAuthority;
      if (artifact.kind === "sources") {
        if (run.search === undefined) {
          fail("ANALYSIS_RUNNER_PROTOCOL_INVALID", "Grounded sources lack a search run authority.", {
            status: 502,
          });
        }
        const thread = findThread(state, threadId);
        const inputMessage = thread.messages.find((message) => message.id === run.inputMessageId);
        if (!inputMessage) corrupt();
        const domainConstraint = deriveIntegrationGroundedSearchDomainConstraint(inputMessage.content);
        const queryPlan = planIntegrationGroundedSearchQuery(inputMessage.content, run.search.mode, domainConstraint, run.searchQueryFragments);
        groundedSearchAuthority = createIntegrationGroundedSearchArtifactAuthority({
          query: queryPlan.query,
          mode: run.search.mode,
          queryPlanDigest: queryPlan.digest,
          domainConstraintDigest: domainConstraint?.digest ?? null,
        });
        if (
          sourceArtifact.id !== integrationGroundedSearchBoundArtifactId(sourceArtifact.spec, groundedSearchAuthority)
        ) {
          fail("ANALYSIS_RUNNER_PROTOCOL_INVALID", "Grounded source artifact authority is invalid.", {
            status: 502,
          });
        }
      }
      const record = {
        ...artifact,
        principalId: scope.principalId,
        browserSessionId: scope.browserSessionId,
        browserSessionPolicy: "same-browser-session",
        threadId,
        runId,
        createdAt,
        ...(groundedSearchAuthority === undefined
          ? {}
          : {
              groundedSearchSourceArtifactId: sourceArtifact.id,
              groundedSearchAuthority,
            }),
      };
      state.artifacts.push(record);
      appendEvent(run, "artifact.created", { artifact }, createdAt);
      return { changed: true, result: ownedArtifact(record) };
    });
  }

  async function acknowledgeCommittedDocumentArtifacts(scope, threadId, runId, rawArtifacts) {
    const files = Array.isArray(rawArtifacts)
      ? rawArtifacts.filter((artifact) => inspectIntegrationDocumentWorkerFileArtifact(artifact))
      : [];
    if (files.length === 0) return;
    if (files.length !== 2) {
      fail("ANALYSIS_RUNNER_PROTOCOL_INVALID", "Analysis runner returned an incomplete document pair.", { status: 502 });
    }
    const commits = files.map((artifact) => inspectIntegrationDocumentWorkerCommittedFileArtifact(artifact));
    if (!commits[0] || !commits[1] || commits[0].digest !== commits[1].digest) {
      fail("ANALYSIS_RUNNER_PROTOCOL_INVALID", "Analysis runner returned an uncommitted document pair.", { status: 502 });
    }
    const receiptDigest = inspectIntegrationDocumentWorkerFileArtifact(files[0]).receipt.digest;
    await mutate(scope, (state) => {
      const intent = state.documentCommitIntents.find((candidate) =>
        candidate.runId === runId && candidate.receiptDigest === receiptDigest
      );
      if (!intent || intent.threadId !== threadId) corrupt();
      if (intent.status === "committed") {
        if (intent.workerAckDigest !== commits[0].digest) corrupt();
        return { changed: false, result: null };
      }
      intent.status = "committed";
      intent.updatedAt = timestamp();
      intent.workerAckDigest = commits[0].digest;
      intent.committedAt = commits[0].committedAt;
      publishCommittedDocumentEvents(state, intent, intent.updatedAt);
      return { changed: true, result: null };
    });
  }

  async function authorizeDocumentCommit(scope, threadId, runId, rawArtifacts) {
    const files = Array.isArray(rawArtifacts)
      ? rawArtifacts.map((artifact) => ({
          artifact,
          metadata: inspectIntegrationDocumentWorkerFileArtifact(artifact),
        }))
      : [];
    if (
      files.length !== 2 ||
      files.some(({ metadata }) => !metadata) ||
      files[0].metadata.role !== "source" ||
      files[1].metadata.role !== "pdf" ||
      files[0].metadata.receipt.digest !== files[1].metadata.receipt.digest
    ) {
      fail("ANALYSIS_RUNNER_PROTOCOL_INVALID", "Document commit authorization pair is invalid.", { status: 502 });
    }
    const receiptDigest = files[0].metadata.receipt.digest;
    return mutate(scope, (state) => {
      const run = findRun(state, runId);
      if (run.threadId !== threadId || TERMINAL_RUN_STATUSES.has(run.status)) {
        fail("ANALYSIS_CANCELLED", "Document commit lost its active run authority.", { status: 499 });
      }
      const intent = state.documentCommitIntents.find((candidate) =>
        candidate.runId === runId && candidate.receiptDigest === receiptDigest
      );
      const expectedObjects = files.map(({ artifact, metadata }) => ({
        ref: metadata.workerRef,
        role: metadata.role,
        filename: artifact.spec.filename,
        bytes: artifact.spec.bytes,
        sha256: artifact.spec.sha256,
      }));
      if (
        !intent ||
        intent.threadId !== threadId ||
        intent.status !== "pending" ||
        canonicalJson(intent.objects) !== canonicalJson(expectedObjects)
      ) {
        fail("ANALYSIS_DOCUMENT_COMMIT_AUTHORITY_REQUIRED", "Document commit intent is unavailable.", {
          status: 503,
        });
      }
      return { changed: false, result: true };
    });
  }

  async function authorizeDocumentCompile(scope, threadId, runId, proposedRequest) {
    if (
      proposedRequest?.schemaVersion ===
      INTEGRATION_DOCUMENT_WORKER_COMPILE_ISSUE_REFRESH_SCHEMA_VERSION
    ) {
      let refresh;
      try {
        refresh = integrationExactKeys(
          proposedRequest,
          ["schemaVersion", "previousIssuanceId", "compileAuthorityEpoch", "contentDigest"],
          "document compile issue refresh",
          ["schemaVersion", "previousIssuanceId", "compileAuthorityEpoch", "contentDigest"]
        );
        if (
          !/^iss_[a-f0-9]{16}_[a-f0-9]{64}$/u.test(refresh.previousIssuanceId) ||
          !Number.isSafeInteger(refresh.compileAuthorityEpoch) ||
          refresh.compileAuthorityEpoch < 1 ||
          !/^[a-f0-9]{64}$/u.test(refresh.contentDigest)
        ) throw new Error("document compile refresh authority is invalid");
      } catch (error) {
        fail("ANALYSIS_DOCUMENT_COMPILE_AUTHORITY_REQUIRED", "Document compile refresh is invalid.", {
          status: 500,
          cause: error,
        });
      }
      return mutate(scope, (state) => {
        const run = findRun(state, runId);
        const existing = run.documentCompileIntent;
        if (
          run.threadId !== threadId ||
          TERMINAL_RUN_STATUSES.has(run.status) ||
          !existing ||
          existing.requestId !== null ||
          existing.compileAuthorityTokenDigest !== null ||
          existing.operationDigest !== null ||
          existing.issuanceId !== refresh.previousIssuanceId ||
          existing.contentDigest !== refresh.contentDigest ||
          refresh.compileAuthorityEpoch <= existing.compileAuthorityEpoch
        ) {
          fail("ANALYSIS_DOCUMENT_COMPILE_AUTHORITY_REQUIRED", "Document compile issuance cannot be refreshed.", {
            status: 409,
          });
        }
        existing.compileAuthorityEpoch = refresh.compileAuthorityEpoch;
        existing.issuanceId = createDocumentWorkerCompileIssuanceId(refresh.compileAuthorityEpoch);
        return {
          changed: true,
          result: Object.freeze({
            schemaVersion: INTEGRATION_DOCUMENT_WORKER_COMPILE_ISSUE_INTENT_SCHEMA_VERSION,
            issuanceId: existing.issuanceId,
            compileAuthorityEpoch: existing.compileAuthorityEpoch,
            contentDigest: existing.contentDigest,
          }),
        };
      });
    }
    let candidate = null;
    let request = null;
    let contentDigest;
    let requirementsDigest;
    try {
      if (
        proposedRequest?.schemaVersion ===
        INTEGRATION_DOCUMENT_WORKER_COMPILE_INTENT_CANDIDATE_SCHEMA_VERSION
      ) {
        candidate = integrationExactKeys(
          proposedRequest,
          [
            "schemaVersion",
            "compileAuthorityEpoch",
            "scope",
            "filename",
            "source",
            "sourceSha256",
            "requirements",
          ],
          "document compile intent candidate",
          [
            "schemaVersion",
            "compileAuthorityEpoch",
            "scope",
            "filename",
            "source",
            "sourceSha256",
            "requirements",
          ]
        );
        if (
          !Number.isSafeInteger(candidate.compileAuthorityEpoch) ||
          candidate.compileAuthorityEpoch < 1 ||
          crypto.createHash("sha256").update(candidate.source, "utf8").digest("hex") !==
            candidate.sourceSha256
        ) {
          throw new Error("document compile candidate authority is inconsistent");
        }
        contentDigest = digestDocumentWorkerCompileContent(candidate);
        requirementsDigest = contractDigest(candidate.requirements);
      } else {
        request = validateDocumentWorkerCompileRequest(proposedRequest);
        contentDigest = digestDocumentWorkerCompileContent(request);
        requirementsDigest = contractDigest(request.requirements);
      }
    } catch (error) {
      fail("ANALYSIS_DOCUMENT_COMPILE_AUTHORITY_REQUIRED", "Document compile intent is invalid.", {
        status: 500,
        cause: error,
      });
    }
    let replacedCompileIntent = false;
    const result = await mutate(scope, (state) => {
      const run = findRun(state, runId);
      if (run.threadId !== threadId || TERMINAL_RUN_STATUSES.has(run.status)) {
        fail("ANALYSIS_CANCELLED", "Document compile lost its active run authority.", { status: 499 });
      }
      if (
        (request || candidate).scope.principalId !== scope.principalId ||
        (request || candidate).scope.browserSessionId !== scope.browserSessionId ||
        (request || candidate).scope.threadId !== threadId ||
        (request || candidate).scope.runId !== runId
      ) {
        fail("ANALYSIS_DOCUMENT_COMPILE_AUTHORITY_REQUIRED", "Document compile scope is invalid.", {
          status: 500,
        });
      }
      const existing = run.documentCompileIntent;
      if (candidate !== null) {
        if (existing !== undefined) {
          if (
            existing.contentDigest !== contentDigest ||
            existing.sourceSha256 !== candidate.sourceSha256 ||
            existing.requirementsDigest !== requirementsDigest
          ) {
            const active = activeRuns.get(runId);
            if (
              !active || active.phase !== "running" ||
              active.documentCompileReplacementCount !== 0 ||
              existing.requestId === null ||
              existing.compileAuthorityTokenDigest === null ||
              existing.operationDigest === null ||
              existing.requirementsDigest !== requirementsDigest ||
              existing.compileAuthorityEpoch !== candidate.compileAuthorityEpoch
            ) {
              fail("ANALYSIS_DOCUMENT_COMPILE_AUTHORITY_REQUIRED", "Document compile intent conflicts with this run.", {
                status: 409,
              });
            }
            const issuanceId = createDocumentWorkerCompileIssuanceId(candidate.compileAuthorityEpoch);
            run.documentCompileIntent = {
              schemaVersion: DOCUMENT_COMPILE_INTENT_SCHEMA_VERSION,
              issuanceId,
              requestId: null,
              compileAuthorityEpoch: candidate.compileAuthorityEpoch,
              compileAuthorityTokenDigest: null,
              contentDigest,
              operationDigest: null,
              sourceSha256: candidate.sourceSha256,
              requirementsDigest,
              createdAt: timestamp(),
            };
            replacedCompileIntent = true;
            return {
              changed: true,
              result: Object.freeze({
                schemaVersion: INTEGRATION_DOCUMENT_WORKER_COMPILE_ISSUE_INTENT_SCHEMA_VERSION,
                issuanceId,
                compileAuthorityEpoch: candidate.compileAuthorityEpoch,
                contentDigest,
              }),
            };
          }
          return {
            changed: false,
            result: Object.freeze({
              schemaVersion: INTEGRATION_DOCUMENT_WORKER_COMPILE_ISSUE_INTENT_SCHEMA_VERSION,
              issuanceId: existing.issuanceId,
              compileAuthorityEpoch: existing.compileAuthorityEpoch,
              contentDigest: existing.contentDigest,
            }),
          };
        }
        const issuanceId = createDocumentWorkerCompileIssuanceId(candidate.compileAuthorityEpoch);
        run.documentCompileIntent = {
          schemaVersion: DOCUMENT_COMPILE_INTENT_SCHEMA_VERSION,
          issuanceId,
          requestId: null,
          compileAuthorityEpoch: candidate.compileAuthorityEpoch,
          compileAuthorityTokenDigest: null,
          contentDigest,
          operationDigest: null,
          sourceSha256: candidate.sourceSha256,
          requirementsDigest,
          createdAt: timestamp(),
        };
        return {
          changed: true,
          result: Object.freeze({
            schemaVersion: INTEGRATION_DOCUMENT_WORKER_COMPILE_ISSUE_INTENT_SCHEMA_VERSION,
            issuanceId,
            compileAuthorityEpoch: candidate.compileAuthorityEpoch,
            contentDigest,
          }),
        };
      }
      if (existing === undefined) {
        fail("ANALYSIS_DOCUMENT_COMPILE_AUTHORITY_REQUIRED", "Document compile issuance was not persisted.", {
          status: 503,
        });
      }
      const operationDigest = digestDocumentWorkerCompileOperation(request);
      const compileAuthorityTokenDigest = crypto
        .createHash("sha256")
        .update(request.compileAuthorityToken, "utf8")
        .digest("hex");
      if (
        existing.contentDigest !== contentDigest ||
        existing.issuanceId !== request.issuanceId ||
        existing.compileAuthorityEpoch !== request.compileAuthorityEpoch ||
        existing.sourceSha256 !== request.sourceSha256 ||
        existing.requirementsDigest !== requirementsDigest
      ) {
        fail("ANALYSIS_DOCUMENT_COMPILE_AUTHORITY_REQUIRED", "Document compile intent conflicts with this run.", {
          status: 409,
        });
      }
      if (existing.requestId !== null) {
        if (
          existing.operationDigest !== operationDigest ||
          existing.requestId !== request.requestId ||
          existing.compileAuthorityTokenDigest !== compileAuthorityTokenDigest
        ) {
          fail("ANALYSIS_DOCUMENT_COMPILE_AUTHORITY_REQUIRED", "Document compile intent conflicts with this run.", {
            status: 409,
          });
        }
        return {
          changed: false,
          result: request,
        };
      }
      existing.requestId = request.requestId;
      existing.compileAuthorityTokenDigest = compileAuthorityTokenDigest;
      existing.operationDigest = operationDigest;
      return { changed: true, result: request };
    });
    if (replacedCompileIntent) {
      const active = activeRuns.get(runId);
      if (!active || active.phase !== "running" || active.documentCompileReplacementCount !== 0) {
        fail("ANALYSIS_DOCUMENT_COMPILE_AUTHORITY_REQUIRED", "Document compile correction authority was lost.", {
          status: 409,
        });
      }
      active.documentCompileReplacementCount = 1;
    }
    return result;
  }

  async function authorizePaperAcquisition(scope, threadId, runId, proposed) {
    if (!fileCreationEnabled || !fileWorkerClient) {
      fail("ANALYSIS_PAPER_DISABLED", "Paper acquisition requires the enabled file worker.", { status: 503 });
    }
    return mutate(scope, (state) => {
      const run = findRun(state, runId);
      if (run.threadId !== threadId || TERMINAL_RUN_STATUSES.has(run.status) || run.cancelRequestedAt !== null) {
        fail("ANALYSIS_CANCELLED", "Paper acquisition lost its active run authority.", { status: 499 });
      }
      if (proposed?.schemaVersion === PAPER_ACQUISITION_SCHEMA.select) {
        const selection = resolvePaperSelection(state, run, proposed);
        if (run.paperAcquisitionIntent !== undefined) {
          validatePaperAcquisitionIntent(run.paperAcquisitionIntent, selection, scopeWithRun(scope, threadId, runId));
          return { changed: false, result: selection };
        }
        run.paperAcquisitionIntent = createPaperAcquisitionIntent(selection, timestamp());
        return { changed: true, result: selection };
      }
      if (!run.paperAcquisitionIntent) {
        fail("ANALYSIS_PAPER_AUTHORITY_INVALID", "Select and persist a source before paper acquisition.", { status: 409 });
      }
      const selection = run.paperAcquisitionIntent.selection;
      const next = advancePaperAcquisitionIntent(run.paperAcquisitionIntent, proposed, selection, scopeWithRun(scope, threadId, runId));
      const changed = canonicalJson(next.intent) !== canonicalJson(run.paperAcquisitionIntent);
      run.paperAcquisitionIntent = next.intent;
      return { changed, result: next.result };
    });
  }

  function lookupCommittedPaper(scope, threadId, runId) {
    return inspect(scope, state => {
      const run = findRun(state, runId);
      const checkpoint = run.paperPlannerCheckpoint;
      if (run.threadId !== threadId || !activeRuns.get(runId)?.recoveringPaper ||
          !checkpoint || checkpoint.additionalOutputs || checkpoint.continuationStarted ||
          run.cancelRequestedAt !== null || TERMINAL_RUN_STATUSES.has(run.status)) {
        fail("ANALYSIS_PAPER_AUTHORITY_INVALID", "The paper recovery no longer owns this run.", { status: 409 });
      }
      if (state.documentDeletionIntents.some(intent => intent.threadId === threadId)) {
        fail("ANALYSIS_PAPER_AUTHORITY_INVALID", "The paper is being deleted.", { status: 409 });
      }
      const files = state.artifacts.filter(item => item.runId === runId && item.kind === "file");
      if (files.length === 0) return null;
      const [file] = files;
      // readState has bound the receipt, scope, manifest and published event.
      if (files.length !== 1 || file.workerProfile !== "acquired-paper-v1" ||
          !paperReceiptMatchesIntent(file.paperReceipt, run.paperAcquisitionIntent) ||
          !committedPublicArtifactForPriorContext(state, file)) {
        fail("ANALYSIS_PAPER_AUTHORITY_INVALID", "The selected paper has no unique published commit.", { status: 409 });
      }
      return Object.freeze({ receipt: file.paperReceipt, object: { ref: file.workerRef, index: file.bundleIndex,
        filename: file.spec.filename, mime: file.spec.mime, bytes: file.spec.bytes, sha256: file.spec.sha256 } });
    });
  }

  async function recordPaperCheckpoint(scope, threadId, runId, value) {
    if (!fileCreationEnabled || !fileWorkerClient) fail("ANALYSIS_PAPER_DISABLED", "Paper acquisition requires the enabled file worker.", { status: 503 });
    const candidate = validatePaperCheckpointCandidate(value);
    return mutate(scope, state => {
      const run = findRun(state, runId);
      if (run.threadId !== threadId || TERMINAL_RUN_STATUSES.has(run.status) || run.cancelRequestedAt !== null || run.inference !== undefined) {
        fail("ANALYSIS_CANCELLED", "Paper checkpoint lost its active conversation.", { status: 499 });
      }
      const selected = resolvePaperSelection(state, run, candidate.selection);
      const current = state.artifacts.find(artifact => artifact.runId === runId && artifact.kind === "sources");
      const checkpoint = validatePaperCheckpoint({ schemaVersion: PAPER_CHECKPOINT_SCHEMA,
        selection: { schemaVersion: PAPER_ACQUISITION_SCHEMA.select, sourceArtifactId: selected.sourceArtifactId, sourceIndex: selected.sourceIndex },
        additionalOutputs: candidate.additionalOutputs, report: candidate.report === null ? null : publicText(candidate.report, "paper report"),
        currentSourceId: current?.id ?? null, continuationStarted: false, completionText: null, recoveryAttempts: 0 });
      if (run.paperPlannerCheckpoint !== undefined) {
        const previous = run.paperPlannerCheckpoint;
        if (canonicalJson({ ...previous, continuationStarted: false, completionText: null, recoveryAttempts: 0 }) !== canonicalJson(checkpoint)) {
          fail("ANALYSIS_PAPER_CHECKPOINT_INVALID", "Paper checkpoint conflicts with this conversation.", { status: 409 });
        }
        return { changed: false, result: true };
      }
      if (run.paperAcquisitionIntent !== undefined) validatePaperAcquisitionIntent(run.paperAcquisitionIntent, selected, scopeWithRun(scope, threadId, runId));
      else run.paperAcquisitionIntent = createPaperAcquisitionIntent(selected, timestamp());
      run.paperPlannerCheckpoint = checkpoint;
      return { changed: true, result: true };
    });
  }

  async function authorizeFilePublish(scope, threadId, runId, proposedRequest) {
    let candidate = null;
    let request = null;
    let contentDigest;
    let filesDigest;
    try {
      if (proposedRequest?.schemaVersion === INTEGRATION_FILE_WORKER_INTENT_CANDIDATE_SCHEMA_VERSION) {
        candidate = integrationExactKeys(
          proposedRequest,
          ["schemaVersion", "authorityEpoch", "scope", "files", "contentDigest"],
          "file publish intent candidate",
          ["schemaVersion", "authorityEpoch", "scope", "files", "contentDigest"]
        );
        if (!Number.isSafeInteger(candidate.authorityEpoch) || candidate.authorityEpoch < 1) corrupt();
        contentDigest = digestFileWorkerContent(candidate);
        if (contentDigest !== candidate.contentDigest) corrupt();
        filesDigest = contractDigest(candidate.files);
      } else {
        const normalized = validateFileWorkerPublishRequest(proposedRequest);
        request = publicFileWorkerPublishRequest(normalized);
        for (const file of normalized.files) file.bytesValue.fill(0);
        contentDigest = digestFileWorkerContent({
          scope: request.scope,
          files: request.files.map(({ index, filename, mime, bytes, sha256 }) => ({
            index, filename, mime, bytes, sha256,
          })),
        });
        filesDigest = contractDigest(request.files.map(({ index, filename, mime, bytes, sha256 }) => ({
          index, filename, mime, bytes, sha256,
        })));
      }
    } catch (error) {
      fail("ANALYSIS_FILE_PUBLISH_AUTHORITY_REQUIRED", "File publish intent is invalid.", {
        status: 500,
        cause: error,
      });
    }
    return mutate(scope, (state) => {
      const run = findRun(state, runId);
      const authority = candidate || request;
      if (run.threadId !== threadId || TERMINAL_RUN_STATUSES.has(run.status)) {
        fail("ANALYSIS_CANCELLED", "File publish lost its active run authority.", { status: 499 });
      }
      if (
        authority.scope.principalId !== scope.principalId ||
        authority.scope.browserSessionId !== scope.browserSessionId ||
        authority.scope.threadId !== threadId || authority.scope.runId !== runId
      ) fail("ANALYSIS_FILE_PUBLISH_AUTHORITY_REQUIRED", "File publish scope is invalid.", { status: 500 });
      const existing = run.filePublishIntent;
      if (candidate) {
        if (existing !== undefined) {
          if (existing.contentDigest !== contentDigest || existing.filesDigest !== filesDigest) {
            fail("ANALYSIS_FILE_PUBLISH_AUTHORITY_REQUIRED", "File publish intent conflicts with this run.", {
              status: 409,
            });
          }
          return {
            changed: false,
            result: Object.freeze({
              schemaVersion: INTEGRATION_FILE_WORKER_ISSUE_INTENT_SCHEMA_VERSION,
              issuanceId: existing.issuanceId,
              authorityEpoch: existing.authorityEpoch,
              contentDigest: existing.contentDigest,
            }),
          };
        }
        const issuanceId = createFileWorkerIssuanceId(candidate.authorityEpoch);
        run.filePublishIntent = {
          schemaVersion: FILE_PUBLISH_INTENT_SCHEMA_VERSION,
          issuanceId,
          requestId: null,
          authorityEpoch: candidate.authorityEpoch,
          authorityTokenDigest: null,
          contentDigest,
          operationDigest: null,
          filesDigest,
          createdAt: timestamp(),
        };
        return {
          changed: true,
          result: Object.freeze({
            schemaVersion: INTEGRATION_FILE_WORKER_ISSUE_INTENT_SCHEMA_VERSION,
            issuanceId,
            authorityEpoch: candidate.authorityEpoch,
            contentDigest,
          }),
        };
      }
      if (!existing) {
        fail("ANALYSIS_FILE_PUBLISH_AUTHORITY_REQUIRED", "File issuance was not persisted.", { status: 503 });
      }
      const operationDigest = digestFileWorkerPublishOperation(request);
      const tokenDigest = crypto.createHash("sha256").update(request.authorityToken, "utf8").digest("hex");
      if (
        existing.contentDigest !== contentDigest || existing.filesDigest !== filesDigest ||
        existing.issuanceId !== request.issuanceId || existing.authorityEpoch !== request.authorityEpoch
      ) fail("ANALYSIS_FILE_PUBLISH_AUTHORITY_REQUIRED", "File publish intent conflicts with this run.", { status: 409 });
      if (existing.requestId !== null) {
        if (
          existing.requestId !== request.requestId || existing.operationDigest !== operationDigest ||
          existing.authorityTokenDigest !== tokenDigest
        ) fail("ANALYSIS_FILE_PUBLISH_AUTHORITY_REQUIRED", "File publish replay conflicts with this run.", { status: 409 });
        return { changed: false, result: request };
      }
      existing.requestId = request.requestId;
      existing.operationDigest = operationDigest;
      existing.authorityTokenDigest = tokenDigest;
      return { changed: true, result: request };
    });
  }

  async function authorizeFileCommit(scope, threadId, runId, rawArtifacts) {
    const files = Array.isArray(rawArtifacts)
      ? rawArtifacts.map((artifact) => ({ artifact, metadata: inspectIntegrationFileWorkerArtifact(artifact) }))
      : [];
    if (
      files.length < 1 || files.length > FILE_WORKER_LIMITS.maximumFiles || files.some(({ metadata }, index) => (
        !metadata || metadata.index !== index || metadata.receipt.digest !== files[0]?.metadata?.receipt?.digest
      ))
    ) fail("ANALYSIS_RUNNER_PROTOCOL_INVALID", "File commit authorization bundle is invalid.", { status: 502 });
    const receiptDigest = files[0].metadata.receipt.digest;
    return mutate(scope, (state) => {
      const run = findRun(state, runId);
      if (run.threadId !== threadId || TERMINAL_RUN_STATUSES.has(run.status)) {
        fail("ANALYSIS_CANCELLED", "File commit lost its active run authority.", { status: 499 });
      }
      const intent = state.documentCommitIntents.find((item) => (
        item.schemaVersion === FILE_COMMIT_INTENT_SCHEMA_VERSION && item.runId === runId &&
        item.receiptDigest === receiptDigest
      ));
      const expected = files.map(({ artifact, metadata }) => ({
        ref: metadata.workerRef,
        index: metadata.index,
        filename: artifact.spec.filename,
        bytes: artifact.spec.bytes,
        sha256: artifact.spec.sha256,
      }));
      if (!intent || intent.threadId !== threadId || !["pending", "committed"].includes(intent.status) || canonicalJson(intent.objects) !== canonicalJson(expected)) {
        fail("ANALYSIS_FILE_COMMIT_AUTHORITY_REQUIRED", "File commit intent is unavailable.", { status: 503 });
      }
      return { changed: false, result: true };
    });
  }

  async function acknowledgeCommittedFileArtifacts(scope, threadId, runId, rawArtifacts) {
    const files = Array.isArray(rawArtifacts)
      ? rawArtifacts.filter((artifact) => inspectIntegrationFileWorkerArtifact(artifact))
      : [];
    if (files.length === 0) return;
    // One run can retrieve an original paper and create a separate bundle.
    // Acknowledge each complete receipt, never flatten distinct operations.
    const bundles = new Map();
    for (const file of files) {
      const metadata = inspectIntegrationFileWorkerArtifact(file);
      const commit = inspectIntegrationFileWorkerCommit(file);
      const receiptDigest = metadata.receipt.digest;
      const bundle = bundles.get(receiptDigest) || { commit, refs: new Set() };
      if (!commit || bundle.commit.digest !== commit.digest || bundle.refs.has(metadata.workerRef)) {
        fail("ANALYSIS_RUNNER_PROTOCOL_INVALID", "Analysis runner returned an uncommitted or inconsistent file bundle.", { status: 502 });
      }
      bundle.refs.add(metadata.workerRef);
      bundles.set(receiptDigest, bundle);
    }
    await mutate(scope, (state) => {
      let changed = false;
      for (const [receiptDigest, { commit, refs }] of bundles) {
        const intent = state.documentCommitIntents.find((candidate) => (
          candidate.schemaVersion === FILE_COMMIT_INTENT_SCHEMA_VERSION && candidate.runId === runId &&
          candidate.receiptDigest === receiptDigest
        ));
        if (!intent || intent.threadId !== threadId || intent.objects.length !== refs.size ||
            intent.objects.some(object => !refs.has(object.ref))) corrupt();
        if (intent.status === "committed") {
          if (intent.workerAckDigest !== commit.digest) corrupt();
          continue;
        }
        intent.status = "committed";
        intent.updatedAt = timestamp();
        intent.workerAckDigest = commit.digest;
        intent.committedAt = commit.committedAt;
        publishCommittedDocumentEvents(state, intent, intent.updatedAt);
        changed = true;
      }
      return { changed, result: null };
    });
  }

  function normalizeRunnerResult(value, { searchExpected = false, inference } = {}) {
    const result = exact(
      value,
      ["schemaVersion", "text", "kind", "toolCalls", "executionStatus", "artifacts"],
      ["schemaVersion", "text", "kind", "toolCalls", "executionStatus", "artifacts"],
      "analysis runner result"
    );
    if (result.schemaVersion !== INTEGRATION_ANALYSIS_PLANNER_SCHEMA_VERSION) {
      fail("ANALYSIS_RUNNER_PROTOCOL_INVALID", "Analysis runner schema is invalid.", { status: 502 });
    }
    if (result.kind !== "direct" && result.kind !== "analysis") {
      fail("ANALYSIS_RUNNER_PROTOCOL_INVALID", "Analysis runner result kind is invalid.", { status: 502 });
    }
    integrationBoundedInteger(result.toolCalls, "analysis runner toolCalls", {
      maximum: INTEGRATION_ANALYSIS_MAX_TOOL_CALLS,
    });
    if (result.executionStatus !== null && !/^[a-z_]{1,40}$/u.test(String(result.executionStatus))) {
      fail("ANALYSIS_RUNNER_PROTOCOL_INVALID", "Analysis runner execution status is invalid.", { status: 502 });
    }
    if (!Array.isArray(result.artifacts) || result.artifacts.length > INTEGRATION_ANALYSIS_SESSION_LIMITS.maximumArtifactsPerRun) {
      fail("ANALYSIS_RUNNER_PROTOCOL_INVALID", "Analysis runner artifacts exceed their bound.", { status: 502 });
    }
    const artifacts = Object.freeze(result.artifacts.map((artifact) => {
      const publicArtifact = sanitizeIntegrationArtifact(artifact);
      // Worker provenance and commit acknowledgement are non-enumerable
      // WeakMap authority attached to the exact returned object. Preserve that
      // object internally after validating its public projection; cloning it
      // here would turn a committed file into an unsealed public lookalike.
      return publicArtifact.kind === "file" && (
        inspectIntegrationDocumentWorkerFileArtifact(artifact) || inspectIntegrationFileWorkerArtifact(artifact)
      )
        ? artifact
        : publicArtifact;
    }));
    const sources = artifacts.filter((artifact) => artifact.kind === "sources");
    if (
      (result.kind === "direct" && (
        result.toolCalls !== 0 ||
        result.executionStatus !== null ||
        artifacts.some((artifact) => artifact.kind !== "sources")
      )) ||
      (result.kind === "analysis" && (result.toolCalls < 1 || result.executionStatus === null)) ||
      (!searchExpected && sources.length !== 0) ||
      (searchExpected && sources.length !== 1)
    ) {
      fail("ANALYSIS_RUNNER_PROTOCOL_INVALID", "Analysis runner result fields are inconsistent.", { status: 502 });
    }
    let text;
    if (inference !== undefined) {
      if (result.kind !== "direct" || result.toolCalls !== 0 || artifacts.length !== 0 || result.executionStatus !== null) {
        fail("ANALYSIS_RUNNER_PROTOCOL_INVALID", "Inference-only runs cannot return tool results.", { status: 502 });
      }
      if (inference.responseFormat === "json_object") {
        try {
          const raw = integrationBoundedText(result.text, "analysis runner text", 32_000);
          text = publicInferenceJson(raw, value => conversationText(value, "analysis runner text"));
        } catch {
          fail("ANALYSIS_RUNNER_PROTOCOL_INVALID", "Inference-only JSON response is invalid.", { status: 502 });
        }
      }
    }
    text ??= conversationText(result.text, "analysis runner text");
    return Object.freeze({
      schemaVersion: result.schemaVersion,
      text,
      kind: result.kind,
      toolCalls: result.toolCalls,
      executionStatus: result.executionStatus,
      artifacts,
    });
  }

  function outputChunks(text) {
    const chunks = [];
    // Event text is bounded in UTF-16 units. Keep Unicode scalars intact,
    // and keep "</" together so replay never sees a new standalone root path.
    for (let start = 0; start < text.length;) {
      let end = Math.min(start + 4_000, text.length);
      if (end < text.length) {
        const next = text.charCodeAt(end);
        if ((next >= 0xdc00 && next <= 0xdfff) || (text[end - 1] === "<" && text[end] === "/")) end--;
      }
      chunks.push(text.slice(start, end));
      start = end;
    }
    return chunks;
  }

  async function completeRun(scope, runId, result) {
    for (const artifact of result.artifacts) {
      // File artifacts are captured as an exact worker-sealed pair before the
      // worker commit. The planner intentionally returns only their public
      // projection, so replaying those clones through recordArtifact would
      // discard provenance and falsely reject a valid committed run.
      if (artifact.kind === "file") continue;
      await recordArtifact(scope, findRunThreadIdForActive(runId), runId, artifact);
    }
    return mutate(scope, (state) => {
      const run = findRun(state, runId);
      if (TERMINAL_RUN_STATUSES.has(run.status)) return { changed: false, result: ownedRun(run) };
      const documentIntents = state.documentCommitIntents.filter((intent) => intent.runId === runId);
      if (documentIntents.some((intent) => intent.status !== "committed" || intent.eventsPublished !== true)) {
        fail("ANALYSIS_DOCUMENT_ARTIFACT_REQUIRED", "Document artifacts were not durably committed.", {
          status: 502,
        });
      }
      if (!paperAcquisitionSatisfied(state, run) || !paperContinuationSatisfied(run)) {
        fail("ANALYSIS_PAPER_ARTIFACT_REQUIRED", "The selected paper has not been durably delivered.", { status: 502 });
      }
      const thread = findThread(state, run.threadId);
      const completedAt = timestamp();
      closeOpenTools(run, completedAt, "Bounded Python analysis completed.", "tool.completed");
      appendEvent(run, "plan.updated", { steps: planSteps("synthesizing").map((step) => ({ ...step, status: "completed" })) }, completedAt);
      for (const chunk of outputChunks(result.text)) appendEvent(run, "output.delta", { text: chunk }, completedAt);
      appendEvent(run, "output.completed", {}, completedAt);
      appendMessage(thread, { role: "assistant", content: result.text, runId, createdAt: completedAt });
      run.status = "completed";
      run.schedulingState = "terminal";
      run.completedAt = completedAt;
      run.output = result.text;
      run.error = null;
      appendEvent(run, "run.completed", {}, completedAt);
      touchThread(thread, completedAt, { status: "idle", lastRunId: runId });
      return { changed: true, result: ownedRun(run) };
    });
  }

  function findRunThreadIdForActive(runId) {
    const active = activeRuns.get(runId);
    if (!active) notFound("Run");
    return active.threadId;
  }

  async function failRun(scope, runId, error) {
    return mutate(scope, (state) => {
      const run = findRun(state, runId);
      if (TERMINAL_RUN_STATUSES.has(run.status)) return { changed: false, result: ownedRun(run) };
      const cancelled = error?.code === "ANALYSIS_CANCELLED" || activeRuns.get(runId)?.controller.signal.aborted;
      const documentIntents = state.documentCommitIntents.filter((intent) => intent.runId === runId);
      if (
        !cancelled &&
        documentIntents.length > 0 &&
        paperAcquisitionSatisfied(state, run) &&
        paperContinuationSatisfied(run) &&
        documentIntents.every((intent) => intent.status === "committed" && intent.eventsPublished === true)
      ) {
        completeRecoveredDocumentRun(state, run, timestamp());
        return { changed: true, result: ownedRun(run) };
      }
      if (
        !cancelled &&
        documentIntents.some((intent) => intent.status === "pending")
      ) {
        return { changed: false, result: ownedRun(run) };
      }
      const thread = findThread(state, run.threadId);
      const failedAt = timestamp();
      closeOpenTools(
        run,
        failedAt,
        cancelled ? "Analysis execution was cancelled." : "Analysis execution did not complete."
      );
      if (cancelled) {
        run.status = "cancelled";
        run.schedulingState = "terminal";
        run.cancelRequestedAt ||= failedAt;
        run.completedAt = failedAt;
        run.error = null;
        appendEvent(run, "run.cancelled", {}, failedAt);
      } else {
        const errorCode = publicErrorCode(error);
        run.status = "failed";
        run.schedulingState = "terminal";
        run.completedAt = failedAt;
        run.error = {
          code: errorCode,
          message: publicFailureMessage(error, errorCode),
        };
        appendEvent(run, "run.failed", {}, failedAt);
      }
      touchThread(thread, failedAt, { status: "idle", lastRunId: runId });
      return { changed: true, result: ownedRun(run) };
    });
  }

  async function executeRun(scope, threadId, runId) {
    let finalCallbackDigest = "";
    let finalCallbackCount = 0;
    const privateDocumentEvidence = [];
    let revisionMaterial = null;
    try {
      const prepared = await mutate(scope, (state) => {
        const run = findRun(state, runId);
        if (TERMINAL_RUN_STATUSES.has(run.status)) return { changed: false, result: null };
        const thread = findThread(state, threadId);
        const input = inputForRun(state, run);
        const revisionLineage = input.inference === undefined ? revisionLineageForRun(state, run, input) : null;
        const startedAt = timestamp();
        run.status = "running";
        run.schedulingState = "running";
        const paperResume = activeRuns.get(runId)?.recoveringPaper ? paperResumeForRun(state, run) : undefined;
        // Charge the recovered executor in the same durable write that grants it
        // the run, before it can issue any tool or provider request.
        if (paperResume) {
          run.paperPlannerCheckpoint = { ...run.paperPlannerCheckpoint,
            recoveryAttempts: run.paperPlannerCheckpoint.recoveryAttempts + 1 };
        }
        run.startedAt ||= startedAt;
        appendEvent(run, "run.status", { status: "running" }, startedAt);
        touchThread(thread, startedAt, { status: "running", lastRunId: runId });
        return {
          changed: true,
          result: Object.freeze({ input, revisionLineage, paperResume }),
        };
      });
      if (!prepared) return;
      const { input, revisionLineage, paperResume } = prepared;
      const active = activeRuns.get(runId);
      if (!active) fail("ANALYSIS_RUNNER_UNAVAILABLE", "Analysis run ownership was lost.", { status: 503 });
      let visionEvidence;
      if (input.retainedAttachments !== undefined) {
        if (visionClient === undefined) {
          fail("ANALYSIS_VISION_NOT_READY", "Retained image input has no bound local vision authority.", {
            status: 503,
          });
        }
        visionEvidence = await serializedVision(async () => {
          const retained = await readAttachmentBlobs(
            scope,
            stateRoot,
            input.retainedAttachments,
            attachmentBufferLifecycle
          );
          try {
            return await visionClient.describe(
              scopeWithRun(scope, threadId, runId),
              Object.freeze({ prompt: input.prompt, attachments: retained }),
              Object.freeze({ signal: active.controller.signal })
            );
          } finally {
            wipeStagedAttachmentBuffers(retained, attachmentBufferLifecycle, "vision-finally");
          }
        }, active.controller.signal);
      }
      if (revisionLineage) {
        revisionMaterial = await fetchRevisionSource(
          scope,
          threadId,
          revisionLineage,
          active.controller.signal
        );
      }
      const runnerInput = Object.freeze({
        prompt: input.prompt,
        conversation: input.conversation,
        priorArtifacts: input.priorArtifacts,
        ...(input.inference === undefined ? {} : { inference: input.inference }),
        ...(input.search === undefined ? {} : { search: input.search }),
        ...(input.searchQueryFragments === undefined ? {} : { searchQueryFragments: input.searchQueryFragments }),
        ...(visionEvidence === undefined ? {} : { visionEvidence }),
      });
      const requireToolRun = () => {
        if (input.inference !== undefined) {
          fail("ANALYSIS_RUNNER_PROTOCOL_INVALID", "Inference-only runs cannot use tools or artifacts.", { status: 502 });
        }
      };
      const runnerResult = await analysisRunner.run(
        scopeWithRun(scope, threadId, runId),
        runnerInput,
        Object.freeze({
          signal: active.controller.signal,
          ...(paperResume === undefined ? {} : {
            paperResume, lookupCommittedPaper: () => lookupCommittedPaper(scope, threadId, runId),
          }),
          ...(revisionMaterial === null ? {} : { priorDocument: revisionMaterial.priorDocument }),
          onProgress: async (progress) => recordProgress(scope, runId, progress),
          onSearchQueryPlan: async (fragments) => {
            requireToolRun();
            return await mutate(scope, (state) => {
              const run = findRun(state, runId);
              if (TERMINAL_RUN_STATUSES.has(run.status) || run.cancelRequestedAt !== null || run.search === undefined) {
                fail("ANALYSIS_CANCELLED", "Search planning is no longer active.", { status: 499 });
              }
              if (run.searchQueryFragments !== undefined) return { changed: false, result: run.searchQueryFragments };
              const thread = findThread(state, threadId);
              const message = thread.messages.find((item) => item.id === run.inputMessageId);
              if (!message) corrupt();
              const selected = validateIntegrationSearchQueryFragments(message.content, fragments);
              // Persist the accepted plan before any search leaves the service.
              // Readback/recovery use this exact selection, not a new model call.
              run.searchQueryFragments = [...selected];
              return { changed: true, result: selected };
            });
          },
          onArtifact: async (artifact) => {
            requireToolRun();
            if (inspectIntegrationDocumentWorkerFileArtifact(artifact)) privateDocumentEvidence.push(artifact);
            await recordArtifact(scope, threadId, runId, artifact, revisionLineage);
          },
          onDocumentCompileIntent: async (request) => {
            requireToolRun();
            return authorizeDocumentCompile(scope, threadId, runId, request);
          },
          onDocumentCommitIntent: async (fileArtifacts) => {
            requireToolRun();
            return authorizeDocumentCommit(scope, threadId, runId, fileArtifacts);
          },
          onFilePublishIntent: async (request) => {
            requireToolRun();
            return authorizeFilePublish(scope, threadId, runId, request);
          },
          onPaperAcquireIntent: async (request) => {
            requireToolRun();
            return authorizePaperAcquisition(scope, threadId, runId, request);
          },
          onPaperCheckpoint: async (checkpoint) => {
            requireToolRun();
            return recordPaperCheckpoint(scope, threadId, runId, checkpoint);
          },
          onPaperContinuation: async () => {
            requireToolRun();
            return mutate(scope, state => {
              const run = findRun(state, runId);
              if (!run.paperPlannerCheckpoint || TERMINAL_RUN_STATUSES.has(run.status) || run.cancelRequestedAt !== null) {
                fail("ANALYSIS_CANCELLED", "Paper continuation lost its active conversation.", { status: 499 });
              }
              if (run.paperPlannerCheckpoint.continuationStarted) return { changed: false, result: true };
              run.paperPlannerCheckpoint = { ...run.paperPlannerCheckpoint, continuationStarted: true };
              return { changed: true, result: true };
            });
          },
          onFileCommitIntent: async (fileArtifacts) => {
            requireToolRun();
            return authorizeFileCommit(scope, threadId, runId, fileArtifacts);
          },
          onFinal: async (value) => {
            finalCallbackCount += 1;
            if (finalCallbackCount > 1) {
              fail("ANALYSIS_RUNNER_PROTOCOL_INVALID", "Analysis runner emitted more than one final result.", {
                status: 502,
              });
            }
            finalCallbackDigest = contractDigest(normalizeRunnerResult(value, {
              searchExpected: input.search !== undefined,
              inference: input.inference,
            }));
            await acknowledgeCommittedDocumentArtifacts(scope, threadId, runId, value?.artifacts);
            await acknowledgeCommittedFileArtifacts(scope, threadId, runId, value?.artifacts);
          },
        })
      );
      const result = normalizeRunnerResult(runnerResult, { searchExpected: input.search !== undefined, inference: input.inference });
      if (finalCallbackCount !== 1 || finalCallbackDigest !== contractDigest(result)) {
        fail("ANALYSIS_RUNNER_PROTOCOL_INVALID", "Analysis runner final callback disagreed with its result.", {
          status: 502,
        });
      }
      if (result.kind === "analysis" && !SUCCESSFUL_EXECUTION_STATUSES.has(result.executionStatus)) {
        fail("ANALYSIS_EXECUTION_FAILED", "Analysis execution did not complete successfully.", { status: 502 });
      }
      const documentGate = input.inference !== undefined ? { ok: true } : await evaluateIntegrationDocumentArtifactCompletion(
        classifyIntegrationDocumentArtifactIntent(
          input.prompt,
          input.conversation,
          revisionMaterial === null
            ? input.priorArtifacts.length > 0 &&
                isIntegrationPriorArtifactDocumentConversion(input.prompt)
              ? Object.freeze({
                  active: false,
                  allowImplicitReference: false,
                  preferPriorArtifacts: true,
                  minimumFigureCount: input.priorArtifacts.some(({ kind }) => kind === "plot") ? 1 : 0,
                })
              : false
            : Object.freeze({
                active: true,
                allowImplicitReference: true,
                preferPriorArtifacts: false,
                minimumFigureCount: revisionMaterial.priorDocument.verifiedFigureCount,
              })
        ),
        privateDocumentEvidence
      );
      if (!documentGate.ok) {
        fail("ANALYSIS_DOCUMENT_ARTIFACT_REQUIRED", documentGate.reason, { status: 502 });
      }
      // Only checkpoint success after the callback/result, execution, and all
      // requested document outputs agree. A committed paper alone is not completion.
      await mutate(scope, state => {
        const run = findRun(state, runId);
        if (!run.paperPlannerCheckpoint) return { changed: false, result: null };
        if (TERMINAL_RUN_STATUSES.has(run.status) || run.cancelRequestedAt !== null || !paperAcquisitionSatisfied(state, run)) {
          fail("ANALYSIS_PAPER_CHECKPOINT_INVALID", "Paper continuation has not completed.", { status: 502 });
        }
        run.paperPlannerCheckpoint = { ...run.paperPlannerCheckpoint, completionText: result.text };
        return { changed: true, result: null };
      });
      await completeRun(scope, runId, result);
    } catch (error) {
      await failRun(scope, runId, error).catch(() => {});
    } finally {
      revisionMaterial?.dispose();
      revisionMaterial = null;
      pendingDocumentArtifacts.delete(runId);
    }
  }

  function newScheduledEntry(scope, threadId, runId, controller) {
    let resolveDone;
    const done = new Promise((resolve) => {
      resolveDone = resolve;
    });
    return {
      scope,
      scopeKey: scopeDigest(scope),
      threadId,
      runId,
      controller,
      documentCompileReplacementCount: 0,
      phase: "reserving",
      slotReserved: false,
      promise: null,
      done,
      resolveDone,
    };
  }

  function removeFromQueue(entry) {
    const index = runQueue.indexOf(entry);
    if (index >= 0) runQueue.splice(index, 1);
  }

  function settleQueuedEntry(entry) {
    removeFromQueue(entry);
    if (activeRuns.get(entry.runId) === entry) activeRuns.delete(entry.runId);
    entry.phase = "terminal";
    entry.resolveDone();
  }

  function launchScheduledRun(entry) {
    if (activeRuns.get(entry.runId) !== entry || !entry.slotReserved) return;
    entry.phase = "running";
    const promise = Promise.resolve()
      .then(() => executeRun(entry.scope, entry.threadId, entry.runId))
      .finally(() => {
        if (entry.slotReserved) {
          entry.slotReserved = false;
          plannerRunsInFlight -= 1;
        }
        if (activeRuns.get(entry.runId) === entry) activeRuns.delete(entry.runId);
        entry.phase = "terminal";
        entry.resolveDone();
        pumpQueue();
      });
    entry.promise = promise;
    promise.catch(() => {});
  }

  function pumpQueue() {
    if (drainMode === "abort" || closed || startupRecoveryInProgress) return;
    const blockedScopes = new Set();
    for (const entry of [...runQueue]) {
      if (plannerRunsInFlight >= INTEGRATION_ANALYSIS_SESSION_LIMITS.maximumConcurrentPlannerRuns) break;
      if (entry.phase === "persisting-queued") blockedScopes.add(entry.scopeKey);
      // The earlier durable write fences its own scope. Keep FIFO order among
      // all eligible entries while independent scopes use the available slots.
      if (blockedScopes.has(entry.scopeKey)) continue;
      removeFromQueue(entry);
      if (activeRuns.get(entry.runId) !== entry || entry.phase !== "queued") continue;
      entry.phase = "starting";
      entry.slotReserved = true;
      plannerRunsInFlight += 1;
      launchScheduledRun(entry);
    }
    if (!paperRecoveryScan && deferredPaperScopes.size > 0 && paperQueueHasSpace()) {
      const scopes = [...deferredPaperScopes];
      paperRecoveryScan = (async () => {
        for (const [key, scope] of scopes) {
          if (closed || drainMode === "abort") break;
          await withStateWriter(key, async locks => {
            if (deferredPaperScopes.has(key) && paperQueueHasSpace(key)) {
              await loadRecoveredState(scope, { locks });
            }
          });
        }
      })().catch(() => {}).finally(() => { paperRecoveryScan = null; });
    }
  }

  function requireRunAdmission() {
    if (draining || stateAccessClosed || closed) {
      fail("ANALYSIS_SERVICE_DRAINING", "Durable analysis service is draining and cannot accept a new run.", {
        status: 503,
      });
    }
  }

  // Reserve at the service boundary, before a stalled scope can retain an
  // unbounded number of prompts or attachments awaiting durable admission.
  function boundedRunAdmission(handler) {
    return async (payload, context) => {
      requireRunAdmission();
      const scope = normalizeScopeFromContext(context);
      const key = scopeDigest(scope);
      const count = pendingAdmissionsByScope.get(key) ?? 0;
      if (pendingAdmissions >= INTEGRATION_ANALYSIS_SESSION_LIMITS.maximumQueuedPlannerRuns) {
        conflict("ANALYSIS_QUEUE_SATURATED", "Too many analysis requests are awaiting admission.");
      }
      if (count >= INTEGRATION_ANALYSIS_SESSION_LIMITS.maximumQueuedPlannerRunsPerScope) {
        conflict("ANALYSIS_SCOPE_QUEUE_SATURATED", "Too many requests for this scope are awaiting admission.");
      }
      pendingAdmissions++;
      pendingAdmissionsByScope.set(key, count + 1);
      try {
        return await handler(payload, context, scope);
      } finally {
        pendingAdmissions--;
        const remaining = pendingAdmissionsByScope.get(key) - 1;
        if (remaining) pendingAdmissionsByScope.set(key, remaining);
        else pendingAdmissionsByScope.delete(key);
      }
    };
  }

  async function createRun(
    scope,
    payload,
    context,
    previousRunId = null,
    { requireHeadPrevious = false } = {}
  ) {
    if (typeof requireHeadPrevious !== "boolean") {
      fail("ANALYSIS_CONFIGURATION_INVALID", "Analysis retry head requirement is invalid.", {
        status: 500,
      });
    }
    requireRunAdmission();
    const threadId = validateIntegrationThreadId(
      previousRunId
        ? await inspect(scope, (state) => findRun(state, previousRunId).threadId)
        : payload.threadId
    );
    // Resume looked up the original thread asynchronously. Drain may have
    // started before this run registered its planner entry.
    if (previousRunId) requireRunAdmission();
    const prompt = conversationText(normalizePrompt(payload.input?.text ?? ""), "analysis prompt");
    if (payload.input?.searchInference !== undefined && typeof payload.input.searchInference !== "boolean") {
      fail("INVALID_REQUEST", "Search inference control must be a boolean.", { status: 400 });
    }
    const inference = payload.input?.inference === undefined ? undefined : validateIntegrationInference(payload.input.inference);
    if (inference !== undefined && (payload.input.search !== undefined || payload.input.searchInference === true ||
        (payload.input.attachments !== undefined && inference.vision !== true))) {
      fail("INVALID_REQUEST", "Inference-only input requires explicit local perception for images and cannot request search.", { status: 400 });
    }
    const inferSearch = inference === undefined && payload.input?.searchInference !== false;
    const inferredResearch = inferSearch ? inferIntegrationDeepResearchRequestFromPrompt(prompt) : null;
    const search = payload.input?.search === undefined
      ? !inferSearch ? undefined : inferredResearch === null
        ? inferIntegrationGroundedSearchRequestFromPrompt(prompt) ?? undefined
        : validateIntegrationSearch({
            mode: inferredResearch.mode,
            limit: INTEGRATION_MAXIMUM_SEARCH_SOURCES,
          })
      : validateIntegrationSearch(payload.input.search);
    if (search !== undefined && !searchEnabled) {
      conflict("GROUNDED_SEARCH_NOT_READY", "Grounded search is not enabled for this Agent runtime.");
    }
    const runId = newRunId();
    const controller = new AbortController();
    const entry = newScheduledEntry(scope, threadId, runId, controller);
    let stagedAttachments = Object.freeze([]);
    let run;
    try {
      activeRuns.set(runId, entry);
      run = await mutate(
        scope,
        async (state) => {
          try {
            stagedAttachments = decodeInlineAttachments(
              payload.input?.attachments,
              scope,
              threadId,
              runId,
              attachmentBufferLifecycle
            );
            if ((stagedAttachments.length > 0 || inference?.vision === true) && visionClient === undefined) {
              conflict(
                "ANALYSIS_VISION_NOT_READY",
                "The downloaded local vision model is not enabled for this Agent runtime."
              );
            }
            const thread = findThread(state, threadId);
            if (requireHeadPrevious && thread.lastRunId !== previousRunId) {
              conflict(
                "ANALYSIS_RUN_NOT_RESUMABLE",
                "An input-less retry is only valid for the thread's latest run."
              );
            }
            if (state.documentDeletionIntents.some((intent) => intent.threadId === thread.id)) {
              conflict("ANALYSIS_THREAD_DELETE_PENDING", "Thread deletion must finish before another run can start.");
            }
            if (thread.status === "running") conflict("ANALYSIS_THREAD_BUSY", "Thread already has an active run.");
            if (state.runs.length >= INTEGRATION_ANALYSIS_SESSION_LIMITS.maximumRunsPerScope) {
              conflict("ANALYSIS_RUN_CAPACITY_EXHAUSTED", "Run capacity is exhausted.");
            }
            const compactionEvent = compactThreadForNextRun(state, thread, prompt, statePersistenceMode);
            if (thread.messages.length > INTEGRATION_ANALYSIS_SESSION_LIMITS.maximumMessagesPerThread - 2) {
              conflict("ANALYSIS_THREAD_FULL", "Thread message capacity is exhausted.");
            }
            const retainedCharacters = thread.messages.reduce((total, message) => total + message.content.length, 0);
            if (
              retainedCharacters + prompt.length + 32_000 >
              INTEGRATION_ANALYSIS_SESSION_LIMITS.maximumMessageCharactersPerThread
            ) {
              conflict("ANALYSIS_THREAD_FULL", "Thread message capacity is exhausted.");
            }
            const lineagePreviousRunId = previousRunId ?? thread.lastRunId;
            if (lineagePreviousRunId !== null) {
              const previous = findRun(state, lineagePreviousRunId);
              if (previous.threadId !== threadId || !TERMINAL_RUN_STATUSES.has(previous.status)) {
                conflict("ANALYSIS_RUN_NOT_RESUMABLE", "Run cannot be resumed.");
              }
            }
            if (
              inference?.vision === true && stagedAttachments.length === 0 &&
              !lineageHasRetainedImageContext(state, thread, lineagePreviousRunId)
            ) {
              fail("ANALYSIS_IMAGE_INPUT_REQUIRED", "Local perception requires current or explicitly reused images.", { status: 400 });
            }
            if (
              inference === undefined &&
              stagedAttachments.length === 0 && visionClient === undefined &&
              lineageHasRetainedImageContext(state, thread, lineagePreviousRunId)
            ) {
              conflict(
                "ANALYSIS_VISION_NOT_READY",
                "The retained images require the downloaded local vision model."
              );
            }
            const queued =
              plannerRunsInFlight >= INTEGRATION_ANALYSIS_SESSION_LIMITS.maximumConcurrentPlannerRuns ||
              runQueue.length > 0;
            if (queued) {
              const queuedForScope = runQueue.filter((item) => item.scopeKey === entry.scopeKey).length;
              if (runQueue.length >= INTEGRATION_ANALYSIS_SESSION_LIMITS.maximumQueuedPlannerRuns) {
                conflict("ANALYSIS_QUEUE_SATURATED", "The bounded analysis queue is full.");
              }
              if (queuedForScope >= INTEGRATION_ANALYSIS_SESSION_LIMITS.maximumQueuedPlannerRunsPerScope) {
                conflict("ANALYSIS_SCOPE_QUEUE_SATURATED", "This analysis scope has reached its queue limit.");
              }
              entry.phase = "persisting-queued";
              runQueue.push(entry);
            } else {
              entry.phase = "reserved-starting";
              entry.slotReserved = true;
              plannerRunsInFlight += 1;
            }
            const createdAt = timestamp();
            const retainedAttachments = await stageAttachmentBlobs(
              scope,
              state,
              stateRoot,
              stagedAttachments,
              {
                testOnly,
                bufferLifecycle: attachmentBufferLifecycle,
                storagePolicy: fixedAttachmentStoragePolicy,
                statfsImpl: attachmentStatfs,
              }
            );
            const inputMessage = appendMessage(thread, {
              role: "user",
              content: prompt,
              runId,
              createdAt,
              ...(retainedAttachments.length === 0 ? {} : { attachments: retainedAttachments }),
            });
            if (
              retainedAttachments.length > 0 &&
              thread.compaction !== undefined &&
              thread.compaction.activeImage !== null
            ) {
              thread.compaction.activeImage = null;
              refreshThreadCompactionDigest(thread);
            }
            const record = {
              id: runId,
              threadId,
              previousRunId,
              lineagePreviousRunId,
              principalId: scope.principalId,
              browserSessionId: scope.browserSessionId,
              browserSessionPolicy: "same-browser-session",
              status: "starting",
              schedulingState: queued ? "queued" : "starting",
              createdAt,
              startedAt: null,
              completedAt: null,
              cancelRequestedAt: null,
              output: "",
              error: null,
              authority: {
                kind: "aginti",
                snapshotHash: contractDigest({
                  schemaVersion: INTEGRATION_ANALYSIS_SESSION_SCHEMA_VERSION,
                  threadId,
                  runId,
                  contextDigest: thread.authority.contextDigest,
                  ...(search === undefined ? {} : { search }),
                  ...(!inferSearch ? { searchInference: false } : {}),
                  ...(inference === undefined ? {} : { inference }),
                }),
                runtimeRevision: thread.revision + 1,
                contextDigest: thread.authority.contextDigest,
              },
              inputMessageId: inputMessage.id,
              ...(search === undefined ? {} : { search }),
              ...(!inferSearch ? { searchInference: false } : {}),
              ...(inference === undefined ? {} : { inference }),
              events: [],
            };
            if (previousRunId !== null) {
              const previous = findRun(state, previousRunId);
              const previousInput = thread.messages.find((item) => item.id === previous.inputMessageId);
              if (previousInput?.content === prompt && previous.searchQueryFragments !== undefined
                  && canonicalJson(previous.search) === canonicalJson(search)) {
                record.searchQueryFragments = [...previous.searchQueryFragments];
              }
            }
            appendEvent(record, "run.status", { status: "starting" }, createdAt);
            if (compactionEvent !== null) {
              appendEvent(record, "context.compacted", compactionEvent, createdAt);
            }
            state.runs.push(record);
            if (statePersistenceMode === INTEGRATION_ANALYSIS_STATE_PERSISTENCE_MODES.nativeV3) {
              thread.activeImageContext = retainedAttachmentDescriptorsForRun(state, record).length > 0;
            }
            touchThread(thread, createdAt, { status: "running", lastRunId: runId });
            const result = ownedRun(record);
            return { changed: true, result, receiptResult: Object.freeze({ run: result }) };
          } finally {
            wipeStagedAttachmentBuffers(
              stagedAttachments,
              attachmentBufferLifecycle,
              "create-run-serialized-finally"
            );
            stagedAttachments = Object.freeze([]);
          }
        },
        {
          create: false,
          receipt: {
            pathname: previousRunId === null ? INTEGRATION_RPC_PATHS.runsStart : INTEGRATION_RPC_PATHS.runsResume,
            payload: previousRunId === null ? payload : context.payload,
            context,
          },
        }
      );
    } catch (error) {
      removeFromQueue(entry);
      if (entry.slotReserved) {
        entry.slotReserved = false;
        plannerRunsInFlight -= 1;
      }
      if (activeRuns.get(runId) === entry) activeRuns.delete(runId);
      entry.resolveDone();
      pumpQueue();
      throw error;
    } finally {
      wipeStagedAttachmentBuffers(stagedAttachments, attachmentBufferLifecycle, "create-run-finally");
    }
    if (entry.phase === "reserved-starting") {
      entry.phase = "starting";
      launchScheduledRun(entry);
    } else {
      entry.phase = "queued";
      pumpQueue();
    }
    return run;
  }

  async function waitForIdleInternal() {
    for (;;) {
      const entries = [...activeRuns.values()];
      if (entries.length === 0) {
        await Promise.all([pendingStateWork(), paperRecoveryScan]);
        if (activeRuns.size === 0) return;
        continue;
      }
      await Promise.allSettled(entries.map((entry) => entry.done));
    }
  }

  async function cancelEntryForDrain(entry) {
    await mutate(entry.scope, (state) => {
      const run = findRun(state, entry.runId);
      if (TERMINAL_RUN_STATUSES.has(run.status)) return { changed: false, result: null };
      const thread = findThread(state, run.threadId);
      const cancelledAt = timestamp();
      run.cancelRequestedAt = cancelledAt;
      run.completedAt = cancelledAt;
      run.status = "cancelled";
      run.schedulingState = "terminal";
      run.error = null;
      closeOpenTools(run, cancelledAt, "Analysis execution was cancelled during service drain.");
      appendEvent(run, "run.cancelled", {}, cancelledAt);
      touchThread(thread, cancelledAt, { status: "idle", lastRunId: run.id });
      return { changed: true, result: null };
    });
    if (new Set(["queued", "persisting-queued"]).has(entry.phase)) {
      settleQueuedEntry(entry);
    } else {
      entry.controller.abort(
        new IntegrationAnalysisSessionError("ANALYSIS_CANCELLED", "Analysis was cancelled during service drain.", {
          status: 499,
        })
      );
    }
  }

  function startDrain(mode) {
    if (drainTask) {
      if (mode === "abort" && !stateAccessClosed && escalateTimedOutWait) {
        drainMode = "abort";
        escalateTimedOutWait();
        escalateTimedOutWait = null;
      }
      return drainTask;
    }
    draining = true;
    drainMode = mode;
    const escalation = Promise.withResolvers();

    drainTask = createAnalysisDrainTask(async () => {
      try {
        await Promise.all([pendingStateWork(), paperRecoveryScan]);
        if (drainMode === "wait") pumpQueue();
        for (;;) {
          let idle;
          if (drainMode === "wait") {
            idle = waitForIdleInternal();
            await Promise.race([idle, escalation.promise]);
          }
          if (drainMode === "abort") {
            for (const entry of [...activeRuns.values()]) await cancelEntryForDrain(entry);
          }
          await (idle ?? waitForIdleInternal());
          // An admitted state read can discover recovery work during the idle
          // check. Seal admissions with the writer barrier before releasing the root.
          const sealed = await exclusively(() => {
            if (activeRuns.size || paperRecoveryScan) return false;
            stateAccessClosed = true;
            return true;
          });
          if (sealed) break;
        }
        await Promise.all([pendingStateWork(), paperRecoveryScan]);
        await releaseOwnership();
        closed = true;
        return Object.freeze({ drained: true, closed: true, mode: drainMode, activeRuns: 0, queuedRuns: 0 });
      } catch (error) {
        // Only a failure of the cleanup itself releases this task for retry.
        drainTask = null;
        throw error;
      } finally {
        escalateTimedOutWait = null;
      }
    }, () => {
      if (drainMode === "wait" && !stateAccessClosed) escalateTimedOutWait = escalation.resolve;
    });
    return drainTask;
  }

  async function beginDrain(optionsValue = {}) {
    const options = exact(optionsValue, ["mode", "timeoutMs"], [], "analysis drain options");
    const mode = options.mode ?? "wait";
    if (mode !== "wait" && mode !== "abort") {
      fail("INVALID_REQUEST", "Analysis drain mode must be wait or abort.", { status: 400 });
    }
    const timeoutMs = integrationBoundedInteger(options.timeoutMs ?? 30_000, "analysis drain timeoutMs", {
      minimum: 100,
      maximum: 120_000,
    });
    if (closed) {
      return Object.freeze({ drained: true, closed: true, mode, activeRuns: 0, queuedRuns: 0 });
    }
    return startDrain(mode).wait(timeoutMs);
  }

  async function attestation() {
    await withStateWriter(null, () => ensureRoot());
    const unsigned = Object.freeze({
      schemaVersion: INTEGRATION_ANALYSIS_SESSION_SCHEMA_VERSION,
      owner: "aginti",
      authority: "aginti",
      ready: !testOnly,
      testOnly,
      runnerAuthority: testOnly ? "test-only" : "aginti-analysis-planner",
      runnerDigest,
      fixedCoordinatorDigest,
      plannerActivationSchemaVersion: testOnly ? null : INTEGRATION_ANALYSIS_PLANNER_ACTIVATION_SCHEMA_VERSION,
      plannerActivationDigest,
      plannerActivationBrandRequired: !testOnly,
      plannerCoordinatorDigestBound: testOnly ? false : true,
      activationProofRequired: !testOnly,
      activationProofDigest: activationProof?.digest || ZERO_DIGEST,
      activationProof,
      activationProofPinnedAtStartup: activationProof !== null,
      activationProofMatchesBoundCoordinator: testOnly ? activationProof === null : true,
      activationReadinessProbedAtStartup: !testOnly,
      activationReadinessReprobedPerRpc: false,
      stateRootDigest: contractDigest({ stateRoot }),
      statePersistenceMode,
      stateStorageVersion: integrationAnalysisStateStorageVersion(statePersistenceMode),
      r67RollbackCompatible:
        statePersistenceMode === INTEGRATION_ANALYSIS_STATE_PERSISTENCE_MODES.r67CompatibleV2,
      oneFixedStateRoot: true,
      principalBound: true,
      browserSessionBound: true,
      sameBrowserSessionOnly: true,
      requestDerivedPaths: false,
      symlinksRejected: true,
      hardlinksRejected: true,
      privateOwnershipAndModes: true,
      canonicalStateEncoding: true,
      stateEnvelopeDigest: true,
      atomicTempFsyncRename: true,
      directoryFsync: true,
      serializedMutations: true,
      exclusiveServiceLifetimeLock: true,
      ownershipLockHeldAtAttestation: ownershipHeld,
      ownershipReleasedOnlyAfterDrain: true,
      crossProcessSafe: true,
      maximumConcurrentPlannerRuns: INTEGRATION_ANALYSIS_SESSION_LIMITS.maximumConcurrentPlannerRuns,
      maximumQueuedPlannerRuns: INTEGRATION_ANALYSIS_SESSION_LIMITS.maximumQueuedPlannerRuns,
      maximumQueuedPlannerRunsPerScope: INTEGRATION_ANALYSIS_SESSION_LIMITS.maximumQueuedPlannerRunsPerScope,
      ...INTEGRATION_ANALYSIS_PRIOR_ARTIFACT_AUTHORITY_POLICY,
      queuedRunsPersisted: true,
      boundedDrain: true,
      durablePublicReplay: true,
      publicEventHashChain: true,
      artifactBeforeTerminal: true,
      exactCancellation: true,
      interruptedRunRecovery: true,
      ...(searchEnabled
        ? {
            groundedSearchReady: true,
            groundedSearchActivationDigest: plannerActivation?.groundedSearch?.digest || ZERO_DIGEST,
            groundedSearchIntentPersistedBeforeLaunch: true,
            groundedSearchReplayIsReadOnly: true,
          }
        : {}),
      durableMutationReceipts: true,
      mutationRecoveryAuthorityDigest: fixedMutationRecoveryAuthority.digest,
      ...(fixedAttachmentAuthority === null
        ? {}
        : {
            attachmentsReady: true,
            attachmentAuthorityDigest: fixedAttachmentAuthority.digest,
            visionActivationDigest: visionActivation.digest,
            attachmentBytesPersistedOutsideStateEnvelope: true,
            attachmentDescriptorsDurableInMessageReplay: true,
            attachmentContinuationUsesIndexBoundSource: true,
            attachmentTextFollowupsDoNotDuplicateBlobs: true,
            attachmentEmptyRetryRequiresHeadMarker: true,
            attachmentBlobsRevalidatedBeforeInference: true,
            attachmentTextTreatedAsUntrustedData: true,
          }),
      rawExecutionSourcePersisted: false,
      rawExecutionStdoutPersisted: false,
      privateRuntimePathsPersisted: false,
      documentBytesPersistedByCloud: false,
      documentSourcePersistedByCloud: false,
      documentWorkerOpaqueRefs: true,
      documentWorkerReceiptBindings: true,
      documentWorkerPairedCommitIntents: true,
      documentWorkerTwoPhaseDelete: true,
      documentWorkerDeleteIntentBeforeBytes: true,
      documentContentPrincipalAndBrowserSessionBound: true,
      documentContentStreamedWithoutCloudBuffering: true,
      fileWorkerOpaqueRefs: true,
      fileWorkerReceiptBindings: true,
      fileWorkerBundleCommitIntents: true,
      fileWorkerTwoPhaseDelete: true,
      fileBytesPersistedByCloud: false,
      fileContentStreamedWithoutCloudBuffering: true,
      publicActivationLocksChanged: false,
      limitsDigest: contractDigest(INTEGRATION_ANALYSIS_SESSION_LIMITS),
    });
    return Object.freeze({ ...unsigned, digest: contractDigest(unsigned) });
  }

  const service = Object.freeze({
    recoverBeforeListen,

    getStartupRecoveryProof() {
      if (!startupRecoveryProof) {
        fail(
          "ANALYSIS_STARTUP_RECOVERY_REQUIRED",
          "Durable analysis startup recovery must complete before listener activation.",
          { status: 503 }
        );
      }
      return startupRecoveryProof;
    },

    async getIntegrationCapabilities() {
      if (!startupRecoveryProof && !testOnly) {
        fail(
          "ANALYSIS_STARTUP_RECOVERY_REQUIRED",
          "Durable analysis startup recovery must complete before listener activation.",
          { status: 503 }
        );
      }
      const proof = await attestation();
      return Object.freeze({
        analysisSessionAuthority: proof,
        mutationRecoveryAuthority: fixedMutationRecoveryAuthority,
        cancel: true,
        resume: true,
        // Protocol v1 represents an exact terminal-run retry as runs/resume
        // with no replacement input. The idempotency receipt and run lineage
        // make a lost response safe to replay without creating a duplicate.
        retry: true,
        ...(fixedAttachmentAuthority === null
          ? {}
          : { attachments: true, attachmentAuthority: fixedAttachmentAuthority }),
        ...(searchEnabled ? { search: true } : {}),
        ...(searchEnabled ? { research: true } : {}),
        ...(documentCreationEnabled || fileCreationEnabled ? { files: true } : {}),
        ...(plannerRoleStates === undefined ? {} : { roles: plannerRoleStates }),
      });
    },

    async recoverMutation(value) {
      const record = exact(
        value,
        [
          "principalId",
          "browserSessionId",
          "pathname",
          "requestHash",
          "idempotencyKeyDigest",
          "createdAt",
          "recoveryStage",
          "responseReceipt",
        ],
        ["principalId", "browserSessionId", "pathname", "requestHash", "idempotencyKeyDigest"],
        "analysis mutation recovery request"
      );
      const scope = Object.freeze({
        principalId: validateAgintiPrincipalId(record.principalId),
        browserSessionId: validateAgintiBrowserSession(record.browserSessionId),
      });
      if (!integrationRpcPathIsMutation(record.pathname)) {
        fail("INVALID_REQUEST", "Analysis mutation recovery path is invalid.", { status: 400 });
      }
      const requestHash = digest(record.requestHash, "analysis mutation recovery requestHash");
      const idempotencyKeyDigest = digest(
        record.idempotencyKeyDigest,
        "analysis mutation recovery idempotencyKeyDigest"
      );
      return inspect(scope, (state) => {
        if (!state) return null;
        const id = mutationReceiptId(scope, record.pathname, idempotencyKeyDigest);
        const receipt = state.mutationReceipts.find((item) => item.id === id);
        if (!receipt || Date.parse(receipt.expiresAt) <= Date.parse(timestamp())) return null;
        if (receipt.requestHash !== requestHash) {
          conflict("IDEMPOTENCY_CONFLICT", "The durable mutation key belongs to a different request.");
        }
        return assertPublicIntegrationResponse(record.pathname, receipt.response);
      });
    },

    async getAnalysisSessionAttestation() {
      return attestation();
    },

    async beginDrain(options = {}) {
      return beginDrain(options);
    },

    async close(options = {}) {
      const checked = exact(options, ["mode", "timeoutMs"], [], "analysis close options");
      return beginDrain({ ...checked, mode: checked.mode ?? "abort" });
    },

    async listThreads(payload, context) {
      exact(payload, ["limit", "before"], [], "list threads request");
      const scope = normalizeScopeFromContext(context);
      return inspect(scope, (state) => {
        const threads = [...(state?.threads || [])].sort(
          (left, right) => compareText(right.updatedAt, left.updatedAt) || compareText(right.id, left.id)
        );
        let start = 0;
        if (payload.before) {
          const before = validateIntegrationThreadId(payload.before);
          const index = threads.findIndex((thread) => thread.id === before);
          if (index < 0) notFound("Thread cursor");
          start = index + 1;
        }
        const limit = integrationBoundedInteger(payload.limit ?? 50, "thread list limit", { minimum: 1, maximum: 100 });
        const page = threads.slice(start, start + limit);
        return Object.freeze({
          threads: Object.freeze(page.map((thread) => serviceOwnedThread(thread, { includeMessages: false }))),
          nextBefore: start + page.length < threads.length ? page.at(-1)?.id || null : null,
        });
      });
    },

    async createThread(payload, context) {
      exact(payload, ["title"], [], "create thread request");
      const scope = normalizeScopeFromContext(context);
      const title = normalizeTitle(payload.title || "New agent thread");
      return mutate(
        scope,
        (state) => {
          if (state.threads.length >= INTEGRATION_ANALYSIS_SESSION_LIMITS.maximumThreadsPerScope) {
            conflict("ANALYSIS_THREAD_CAPACITY_EXHAUSTED", "Thread capacity is exhausted.");
          }
          const createdAt = timestamp();
          const thread = {
            id: newThreadId(),
            principalId: scope.principalId,
            browserSessionId: scope.browserSessionId,
            browserSessionPolicy: "same-browser-session",
            title,
            status: "idle",
            revision: 1,
            createdAt,
            updatedAt: createdAt,
            lastRunId: null,
            authority: {
              kind: "aginti",
              mapped: true,
              runtimeRevision: 1,
              contextDigest: ZERO_DIGEST,
              lastCompaction: null,
            },
            replay: { prunedMessageCount: 0, anchorDigest: ZERO_DIGEST },
            messages: [],
            ...(statePersistenceMode === INTEGRATION_ANALYSIS_STATE_PERSISTENCE_MODES.nativeV3
              ? { activeImageContext: false }
              : {}),
          };
          state.threads.push(thread);
          return { changed: true, result: Object.freeze({ thread: serviceOwnedThread(thread) }) };
        },
        {
          create: true,
          receipt: {
            pathname: INTEGRATION_RPC_PATHS.threadsCreate,
            payload,
            context,
          },
        }
      );
    },

    async getThread(payload, context) {
      exact(payload, ["threadId"], ["threadId"], "get thread request");
      const scope = normalizeScopeFromContext(context);
      return inspect(scope, (state) => Object.freeze({ thread: serviceOwnedThread(findThread(state, payload.threadId)) }));
    },

    async updateThread(payload, context) {
      exact(payload, ["threadId", "title"], ["threadId", "title"], "update thread request");
      const scope = normalizeScopeFromContext(context);
      const title = normalizeTitle(payload.title);
      return mutate(
        scope,
        (state) => {
          const thread = findThread(state, payload.threadId);
          if (state.documentDeletionIntents.some((intent) => intent.threadId === thread.id)) {
            conflict("ANALYSIS_THREAD_DELETE_PENDING", "Thread deletion must finish before it can be changed.");
          }
          if (thread.title === title) return { changed: false, result: Object.freeze({ thread: serviceOwnedThread(thread) }) };
          touchThread(thread, timestamp());
          thread.title = title;
          return { changed: true, result: Object.freeze({ thread: serviceOwnedThread(thread) }) };
        },
        { receipt: { pathname: INTEGRATION_RPC_PATHS.threadsUpdate, payload, context } }
      );
    },

    async deleteThread(payload, context) {
      exact(payload, ["threadId"], ["threadId"], "delete thread request");
      const scope = normalizeScopeFromContext(context);
      normalizedMutationIdentity(scope, INTEGRATION_RPC_PATHS.threadsDelete, payload, context, {
        required: !testOnly,
      });
      const prepared = await mutate(
        scope,
        (state) => {
          const thread = findThread(state, payload.threadId);
          if (thread.status === "running") conflict("ANALYSIS_THREAD_BUSY", "An active thread cannot be deleted.");
          const record = serviceOwnedThread(thread);
          const runIds = new Set(state.runs.filter((run) => run.threadId === thread.id).map((run) => run.id));
          const artifactObjects = state.artifacts
            .filter((artifact) => runIds.has(artifact.runId) && artifact.kind === "file")
            .map((artifact) => Object.freeze({
              profile: isFileWorkerArtifact(artifact) ? "file" : "document",
              ref: artifact.workerRef,
              runId: artifact.runId,
              receiptDigest: artifact.compileReceiptDigest,
            }));
          if (artifactObjects.length === 0) {
            state.threads = state.threads.filter((item) => item.id !== thread.id);
            state.runs = state.runs.filter((run) => !runIds.has(run.id));
            state.artifacts = state.artifacts.filter((artifact) => !runIds.has(artifact.runId));
            state.documentCommitIntents = state.documentCommitIntents.filter((intent) => !runIds.has(intent.runId));
            const result = Object.freeze({ deleted: true, thread: record, threadId: thread.id });
            return {
              changed: true,
              result: Object.freeze({ direct: true, ...result }),
              receiptResult: result,
            };
          }
          const groups = ["document", "file"]
            .map((profile) => Object.freeze({
              profile,
              objects: Object.freeze(artifactObjects
                .filter((object) => object.profile === profile)
                .map(({ profile: _profile, ...object }) => Object.freeze(object))
                .sort((left, right) =>
                  compareIntegrationDocumentWorkerCodeUnits(left.ref, right.ref) ||
                    compareIntegrationDocumentWorkerCodeUnits(left.runId, right.runId)
                )),
            }))
            .filter(({ objects }) => objects.length > 0);
          if (groups.some(({ profile }) => profile === "document") && !documentWorkerClient) {
            fail("ANALYSIS_DOCUMENT_WORKER_UNAVAILABLE", "Document deletion requires the private workstation worker.", {
              status: 503,
            });
          }
          if (groups.some(({ profile }) => profile === "file") && !fileWorkerClient) {
            fail("ANALYSIS_FILE_WORKER_UNAVAILABLE", "File deletion requires the private workstation worker.", {
              status: 503,
            });
          }
          if (state.documentDeletionIntents.some(
            (intent) => intent.threadId === thread.id && intent.reason === "cancelled-run"
          )) {
            conflict("ANALYSIS_THREAD_DELETE_PENDING", "Cancelled document cleanup must finish before thread deletion.");
          }
          const existing = state.documentDeletionIntents.filter(
            (intent) => intent.threadId === thread.id && intent.reason === "thread-delete"
          );
          if (existing.length > 0) {
            return {
              changed: false,
              deferReceipt: true,
              result: Object.freeze({
                direct: false,
                deletionIds: Object.freeze(existing.map(({ deletionId }) => deletionId)),
                thread: record,
              }),
            };
          }
          if (
            state.documentDeletionIntents.length + groups.length >
            INTEGRATION_ANALYSIS_SESSION_LIMITS.maximumDocumentDeletionIntentsPerScope
          ) {
            conflict("ANALYSIS_DOCUMENT_DELETE_CAPACITY_EXHAUSTED", "Document deletion capacity is exhausted.");
          }
          const workerScope = Object.freeze({
            principalId: scope.principalId,
            browserSessionId: scope.browserSessionId,
            threadId: thread.id,
          });
          const createdAt = timestamp();
          const deletionIds = groups.map(({ profile, objects }) => {
            const fileProfile = profile === "file";
            const deletionId = `${fileProfile ? "fdel_" : "del_"}${contractDigest({
              schemaVersion: fileProfile
                ? "aginti-file-deletion-id-v1"
                : "aginti-document-deletion-id-v1",
              reason: "thread-delete",
              scope: workerScope,
              objects,
            })}`;
            state.documentDeletionIntents.push({
              schemaVersion: fileProfile
                ? FILE_DELETION_INTENT_SCHEMA_VERSION
                : DOCUMENT_DELETION_INTENT_SCHEMA_VERSION,
              deletionId,
              reason: "thread-delete",
              runId: null,
              threadId: thread.id,
              status: "pending",
              createdAt,
              updatedAt: createdAt,
              objects,
              manifestDigest: fileProfile
                ? fileWorkerDeletionManifestDigest({ deletionId, scope: workerScope, objects })
                : integrationDocumentWorkerDeletionManifestDigest({ deletionId, scope: workerScope, objects }),
              workerAckDigest: null,
              tombstoneDigest: null,
              completedAt: null,
            });
            return deletionId;
          });
          return {
            changed: true,
            deferReceipt: true,
            result: Object.freeze({ direct: false, deletionIds: Object.freeze(deletionIds), thread: record }),
          };
        },
        { receipt: { pathname: INTEGRATION_RPC_PATHS.threadsDelete, payload, context } }
      );
      if (prepared.direct) {
        return Object.freeze({ deleted: true, thread: prepared.thread, threadId: prepared.threadId });
      }
      const acknowledged = await inspect(scope, (state) => {
        const intents = prepared.deletionIds.map((deletionId) =>
          state.documentDeletionIntents.find((intent) => intent.deletionId === deletionId)
        );
        return Object.freeze({
          complete: intents.every((intent) => intent && TERMINAL_DOCUMENT_DELETION_STATUSES.has(intent.status)),
        });
      });
      if (!acknowledged.complete) {
        fail("ANALYSIS_DOCUMENT_WORKER_UNAVAILABLE", "Document deletion is durably pending workstation acknowledgement.", {
          status: 503,
        });
      }
      return mutate(
        scope,
        (state) => {
          const thread = findThread(state, payload.threadId);
          const intents = prepared.deletionIds.map((deletionId) =>
            state.documentDeletionIntents.find((intent) => intent.deletionId === deletionId)
          );
          if (intents.some((intent) =>
            !intent || intent.threadId !== thread.id || !TERMINAL_DOCUMENT_DELETION_STATUSES.has(intent.status)
          )) {
            corrupt();
          }
          const record = serviceOwnedThread(thread);
          const runIds = new Set(state.runs.filter((run) => run.threadId === thread.id).map((run) => run.id));
          state.threads = state.threads.filter((item) => item.id !== thread.id);
          state.runs = state.runs.filter((run) => !runIds.has(run.id));
          state.artifacts = state.artifacts.filter((artifact) => !runIds.has(artifact.runId));
          state.documentCommitIntents = state.documentCommitIntents.filter((commit) => !runIds.has(commit.runId));
          const deletionIds = new Set(prepared.deletionIds);
          state.documentDeletionIntents = state.documentDeletionIntents.filter(
            ({ deletionId }) => !deletionIds.has(deletionId)
          );
          const result = Object.freeze({ deleted: true, thread: record, threadId: thread.id });
          return { changed: true, result, receiptResult: result };
        },
        { receipt: { pathname: INTEGRATION_RPC_PATHS.threadsDelete, payload, context } }
      );
    },

    startRun: boundedRunAdmission(async (payload, context, scope) => {
      exact(payload, ["threadId", "input"], ["threadId", "input"], "start run request");
      exact(payload.input, ["text", "search", "searchInference", "inference", "attachments"], ["text"], "start run input");
      const run = await createRun(scope, payload, context, null);
      return Object.freeze({ run });
    }),

    async getRunStatus(payload, context) {
      exact(payload, ["runId"], ["runId"], "get run status request");
      const scope = normalizeScopeFromContext(context);
      return inspect(scope, (state) => Object.freeze({ run: ownedRun(findRun(state, payload.runId)) }));
    },

    async loadRunEvents(payload, context) {
      exact(payload, ["runId", "afterSeq", "afterHash"], ["runId", "afterSeq", "afterHash"], "load run events request");
      integrationBoundedInteger(payload.afterSeq, "load run events afterSeq", { maximum: 10_000_000_000 });
      digest(payload.afterHash, "load run events afterHash");
      if ((payload.afterSeq === 0) !== (payload.afterHash === ZERO_DIGEST)) {
        fail("INVALID_EVENT_CURSOR", "Run event cursor is invalid.", { status: 400 });
      }
      const scope = normalizeScopeFromContext(context);
      const runId = validateIntegrationRunId(payload.runId);
      const record = await inspect(scope, (state) => {
        const run = findRun(state, runId);
        return Object.freeze({
          run: ownedRun(run),
          threadId: run.threadId,
          events: Object.freeze([...run.events]),
        });
      });
      const initialEvents = record.events;
      const initialHeadEvent = initialEvents.at(-1);
      const ledger = Object.freeze({
        owner: "aginti",
        authority: "aginti",
        mappingVersion: PUBLIC_INTEGRATION_EVENT_LEDGER_VERSION,
        durable: true,
        persisted: true,
        contiguous: true,
        monotonic: true,
        bridgeOwned: false,
        principalId: scope.principalId,
        browserSessionId: scope.browserSessionId,
        browserSessionPolicy: "same-browser-session",
        threadId: record.threadId,
        runId,
        async loadEventsAfter(afterSeq) {
          return inspect(scope, (state) => {
            const run = findRun(state, runId);
            return Object.freeze(run.events.filter((event) => event.seq > afterSeq).slice(0, 128));
          });
        },
        async loadCursor(seq) {
          if (seq === 0) return Object.freeze({ seq: 0, hash: ZERO_DIGEST });
          return inspect(scope, (state) => {
            const event = findRun(state, runId).events.find((item) => item.seq === seq);
            return event ? Object.freeze({ seq: event.seq, hash: event.hash }) : null;
          });
        },
        async loadHead() {
          return Object.freeze({ seq: initialHeadEvent?.seq || 0, hash: initialHeadEvent?.hash || ZERO_DIGEST });
        },
      });
      return Object.freeze({
        run: record.run,
        publicEventLedger: ledger,
        once: false,
        streamMs: 25_000,
        pollMs: 100,
      });
    },

    async cancelRun(payload, context) {
      exact(payload, ["runId"], ["runId"], "cancel run request");
      const scope = normalizeScopeFromContext(context);
      const result = await mutate(
        scope,
        (state) => {
          const run = findRun(state, payload.runId);
          const result = ownedRun(run);
          if (TERMINAL_RUN_STATUSES.has(run.status)) {
            return { changed: false, result, receiptResult: Object.freeze({ run: result }) };
          }
          const thread = findThread(state, run.threadId);
          const cancelledAt = timestamp();
          const committedDocuments = state.documentCommitIntents.filter((intent) => intent.runId === run.id);
          if (
            committedDocuments.length > 0 &&
            paperAcquisitionSatisfied(state, run) &&
            paperContinuationSatisfied(run) &&
            committedDocuments.every(
              (intent) => intent.status === "committed" && intent.eventsPublished === true
            )
          ) {
            // The workstation pair is already ACKed, publicly replayable, and
            // accessible. That is the document success boundary; completing
            // deterministically avoids deleting metadata referenced by events
            // when cancellation races the runner's final return.
            completeRecoveredDocumentRun(state, run, cancelledAt);
            const completed = ownedRun(run);
            return {
              changed: true,
              result: completed,
              receiptResult: Object.freeze({ run: completed }),
            };
          }
          const artifactObjects = state.artifacts
            .filter((artifact) => artifact.runId === run.id && artifact.kind === "file")
            .map((artifact) => Object.freeze({
              profile: isFileWorkerArtifact(artifact) ? "file" : "document",
              ref: artifact.workerRef,
              runId: run.id,
              receiptDigest: artifact.compileReceiptDigest,
            }))
            .sort((left, right) => compareIntegrationDocumentWorkerCodeUnits(left.ref, right.ref));
          if (artifactObjects.length > 0) {
            const groups = ["document", "file"]
              .map((profile) => Object.freeze({
                profile,
                objects: Object.freeze(artifactObjects
                  .filter((object) => object.profile === profile)
                  .map(({ profile: _profile, ...object }) => Object.freeze(object))),
              }))
              .filter(({ objects }) => objects.length > 0);
            if (groups.some(({ profile }) => profile === "document") && !documentWorkerClient) {
              fail(
                "ANALYSIS_DOCUMENT_WORKER_UNAVAILABLE",
                "Document cancellation cleanup requires the private workstation worker.",
                { status: 503 }
              );
            }
            if (groups.some(({ profile }) => profile === "file") && !fileWorkerClient) {
              fail(
                "ANALYSIS_FILE_WORKER_UNAVAILABLE",
                "File cancellation cleanup requires the private workstation worker.",
                { status: 503 }
              );
            }
            const missingGroups = groups.filter(({ profile }) => !state.documentDeletionIntents.some(
              (intent) => intent.reason === "cancelled-run" && intent.runId === run.id &&
                (isFileWorkerDeletionIntent(intent) ? "file" : "document") === profile
            ));
            if (
              state.documentDeletionIntents.length + missingGroups.length >
                INTEGRATION_ANALYSIS_SESSION_LIMITS.maximumDocumentDeletionIntentsPerScope &&
              missingGroups.length > 0
            ) {
              conflict("ANALYSIS_DOCUMENT_DELETE_CAPACITY_EXHAUSTED", "Document cancellation cleanup is full.");
            }
            for (const { profile, objects } of missingGroups) {
              const workerScope = Object.freeze({
                principalId: scope.principalId,
                browserSessionId: scope.browserSessionId,
                threadId: thread.id,
              });
              const fileProfile = profile === "file";
              const deletionId = `${fileProfile ? "fdel_" : "del_"}${contractDigest({
                schemaVersion: fileProfile
                  ? "aginti-file-deletion-id-v1"
                  : "aginti-document-deletion-id-v1",
                reason: "cancelled-run",
                runId: run.id,
                scope: workerScope,
                objects,
              })}`;
              state.documentDeletionIntents.push({
                schemaVersion: fileProfile
                  ? FILE_DELETION_INTENT_SCHEMA_VERSION
                  : DOCUMENT_DELETION_INTENT_SCHEMA_VERSION,
                deletionId,
                reason: "cancelled-run",
                runId: run.id,
                threadId: thread.id,
                status: "pending",
                createdAt: cancelledAt,
                updatedAt: cancelledAt,
                objects,
                manifestDigest: fileProfile
                  ? fileWorkerDeletionManifestDigest({ deletionId, scope: workerScope, objects })
                  : integrationDocumentWorkerDeletionManifestDigest({ deletionId, scope: workerScope, objects }),
                workerAckDigest: null,
                tombstoneDigest: null,
                completedAt: null,
              });
            }
          }
          run.cancelRequestedAt = cancelledAt;
          run.completedAt = cancelledAt;
          run.status = "cancelled";
          run.schedulingState = "terminal";
          run.error = null;
          closeOpenTools(run, cancelledAt, "Analysis execution was cancelled.");
          appendEvent(run, "run.cancelled", {}, cancelledAt);
          touchThread(thread, cancelledAt, { status: "idle", lastRunId: run.id });
          const cancelled = ownedRun(run);
          return { changed: true, result: cancelled, receiptResult: Object.freeze({ run: cancelled }) };
        },
        { receipt: { pathname: INTEGRATION_RPC_PATHS.runsCancel, payload, context } }
      );
      const active = activeRuns.get(payload.runId);
      if (active && new Set(["queued", "persisting-queued"]).has(active.phase)) {
        settleQueuedEntry(active);
        pumpQueue();
      } else {
        active?.controller.abort(
          new IntegrationAnalysisSessionError("ANALYSIS_CANCELLED", "Analysis was cancelled.", { status: 499 })
        );
      }
      // Drive a durable staged-or-committed worker cleanup after aborting the
      // live planner. A tunnel outage leaves the private deletion intent for
      // restart replay and blocks further use of this thread until it ACKs.
      await inspect(scope, () => null);
      return Object.freeze({ run: result });
    },

    resumeRun: boundedRunAdmission(async (payload, context, scope) => {
      exact(
        payload,
        ["runId", "input", "reuseAttachments"],
        ["runId"],
        "resume run request"
      );
      if (payload.reuseAttachments !== undefined && payload.reuseAttachments !== true) {
        fail("INVALID_REQUEST", "reuseAttachments must be exactly true when present.", { status: 400 });
      }
      if (payload.input !== undefined && payload.reuseAttachments !== undefined) {
        fail("INVALID_REQUEST", "reuseAttachments is only valid for a retry without input.", { status: 400 });
      }
      if (payload.input !== undefined) {
        exact(payload.input, ["text", "search", "searchInference", "inference", "attachments"], ["text"], "resume run input");
      }
      const previousInput = await inspect(scope, (state) => {
        const previous = findRun(state, payload.runId);
        if (!TERMINAL_RUN_STATUSES.has(previous.status)) {
          conflict("ANALYSIS_RUN_NOT_RESUMABLE", "Run cannot be resumed.");
        }
        const thread = findThread(state, previous.threadId);
        const isHead = thread.lastRunId === previous.id;
        const message = payload.input === undefined && isHead
          ? thread.messages.find((item) => item.id === previous.inputMessageId)
          : null;
        if (payload.input === undefined && isHead && (!message || message.role !== "user")) corrupt();
        return Object.freeze({
          text: message?.content || "",
          ...(previous.search === undefined
            ? {}
            : { search: validateIntegrationSearch(previous.search) }),
          ...(previous.searchInference === false ? { searchInference: false } : {}),
          ...(previous.inference === undefined ? {} : { inference: validateIntegrationInference(previous.inference) }),
          usedAttachments: payload.input === undefined && isHead &&
            (previous.inference === undefined || previous.inference.vision === true)
            ? retainedAttachmentDescriptorsForRun(state, previous).length > 0
            : false,
          isHead,
        });
      });
      let nextInput;
      if (payload.input === undefined) {
        if (!previousInput.isHead) {
          conflict(
            "ANALYSIS_RUN_NOT_RESUMABLE",
            "An input-less retry is only valid for the thread's latest run."
          );
        }
        if (previousInput.usedAttachments && payload.reuseAttachments !== true) {
          conflict(
            "ANALYSIS_ATTACHMENT_REUSE_MARKER_REQUIRED",
            "Retrying an image run requires reuseAttachments: true."
          );
        }
        if (!previousInput.usedAttachments && payload.reuseAttachments === true) {
          fail(
            "ANALYSIS_ATTACHMENT_REUSE_INVALID",
            "The retried run has no retained images to reuse.",
            { status: 400 }
          );
        }
        nextInput = Object.freeze({
          text: previousInput.text,
          ...(previousInput.search === undefined ? {} : { search: previousInput.search }),
          ...(previousInput.searchInference === false ? { searchInference: false } : {}),
          ...(previousInput.inference === undefined ? {} : { inference: previousInput.inference }),
        });
      } else {
        nextInput = Object.freeze({
          text: payload.input.text,
          ...(payload.input.search === undefined
            ? {}
            : { search: validateIntegrationSearch(payload.input.search) }),
          ...(payload.input.searchInference === undefined
            ? {}
            : { searchInference: payload.input.searchInference }),
          ...(payload.input.inference === undefined ? {} : { inference: validateIntegrationInference(payload.input.inference) }),
          ...(payload.input.attachments === undefined
            ? {}
            : { attachments: validateIntegrationImageAttachments(payload.input.attachments) }),
        });
      }
      if (payload.input === undefined) {
        await beforeAttachmentRetryCreate?.(Object.freeze({ runId: payload.runId }));
      }
      const run = await createRun(
        scope,
        { input: nextInput },
        context,
        payload.runId,
        { requireHeadPrevious: payload.input === undefined }
      );
      return Object.freeze({ run });
    }),

    async listArtifacts(payload, context) {
      exact(payload, ["threadId", "runId"], [], "list artifacts request");
      if (Boolean(payload.threadId) === Boolean(payload.runId)) {
        fail("INVALID_REQUEST", "Exactly one artifact owner is required.", { status: 400 });
      }
      const scope = normalizeScopeFromContext(context);
      return inspect(scope, (state) => {
        if (payload.threadId) findThread(state, payload.threadId);
        if (payload.runId) findRun(state, payload.runId);
        const artifacts = (state?.artifacts || [])
          .filter((artifact) =>
            payload.threadId ? artifact.threadId === payload.threadId : artifact.runId === payload.runId
          )
          .filter((artifact) =>
            artifact.kind !== "file" || state.documentCommitIntents.some((intent) =>
              intent.receiptDigest === artifact.compileReceiptDigest &&
              intent.status === "committed" &&
              intent.eventsPublished === true
            )
          )
          .slice(-32)
          .map(ownedArtifact);
        return Object.freeze({ artifacts: Object.freeze(artifacts) });
      });
    },

    async getArtifact(payload, context) {
      exact(payload, ["artifactId"], ["artifactId"], "get artifact request");
      const scope = normalizeScopeFromContext(context);
      const artifactId = validateIntegrationArtifactId(payload.artifactId);
      return inspect(scope, (state) => {
        const artifact = state?.artifacts.find((item) => item.id === artifactId);
        if (
          !artifact ||
          (artifact.kind === "file" && !state.documentCommitIntents.some((intent) =>
            intent.receiptDigest === artifact.compileReceiptDigest && intent.status === "committed"
              && intent.eventsPublished === true
          ))
        ) {
          notFound("Artifact");
        }
        return Object.freeze({ artifact: ownedArtifact(artifact) });
      });
    },

    async getArtifactContent(payload, context) {
      exact(payload, ["artifactId", "metadataOnly", "range"], ["artifactId"], "get artifact content request");
      if (payload.metadataOnly !== undefined && typeof payload.metadataOnly !== "boolean") {
        fail("INVALID_REQUEST", "Artifact content metadataOnly must be a boolean.", { status: 400 });
      }
      const scope = normalizeScopeFromContext(context);
      const artifactId = validateIntegrationArtifactId(payload.artifactId);
      const record = await inspect(scope, (state) => {
        const artifact = state?.artifacts.find((item) => item.id === artifactId);
        if (!artifact || artifact.kind !== "file") notFound("Artifact");
        const commit = state.documentCommitIntents.find((intent) =>
          intent.receiptDigest === artifact.compileReceiptDigest && intent.runId === artifact.runId
        );
        if (!commit || commit.status !== "committed" || commit.eventsPublished !== true) notFound("Artifact");
        const fileProfile = isFileWorkerArtifact(artifact);
        const deletion = state.documentDeletionIntents.find((intent) =>
          intent.threadId === artifact.threadId &&
          isFileWorkerDeletionIntent(intent) === fileProfile &&
          intent.objects.some(({ ref }) => ref === artifact.workerRef)
        );
        if (deletion?.status === "committed") {
          fail("ARTIFACT_CONTENT_GONE", "Artifact content was durably deleted.", { status: 410 });
        }
        return Object.freeze({
          workerRef: artifact.workerRef,
          receiptDigest: artifact.compileReceiptDigest,
          threadId: artifact.threadId,
          runId: artifact.runId,
          filename: artifact.spec.filename,
          mime: artifact.spec.mime,
          bytes: artifact.spec.bytes,
          sha256: artifact.spec.sha256,
          workerProfile: artifact.workerProfile,
        });
      });
      const workerClient = isFileWorkerArtifact({ kind: "file", workerProfile: record.workerProfile })
        ? fileWorkerClient : documentWorkerClient;
      if (!workerClient) {
        fail("ANALYSIS_DOCUMENT_WORKER_UNAVAILABLE", "The private workstation artifact worker is unavailable.", {
          status: 503,
        });
      }
      let range;
      if (payload.range !== undefined) {
        exact(payload.range, ["start", "end"], ["start"], "artifact content range");
        const start = integrationBoundedInteger(payload.range.start, "artifact content range start");
        if (start >= record.bytes) {
          fail("RANGE_NOT_SATISFIABLE", "Artifact content range is not satisfiable.", { status: 416 });
        }
        range = Object.freeze({
          start,
          ...(payload.range.end === undefined
            ? {}
            : { end: integrationBoundedInteger(payload.range.end, "artifact content range end", { minimum: start }) }),
        });
      }
      let content;
      try {
        content = await workerClient.content(
          scopeWithRun(scope, record.threadId, record.runId),
          {
            ref: record.workerRef,
            receiptDigest: record.receiptDigest,
            filename: record.filename,
            mime: record.mime,
            bytes: record.bytes,
            sha256: record.sha256,
            metadataOnly: payload.metadataOnly === true,
            ...(record.workerProfile === "acquired-paper-v1" ? { profile: record.workerProfile } : {}),
            ...(range === undefined ? {} : { range }),
          },
          { signal: context?.abortSignal }
        );
      } catch (error) {
        if (error instanceof IntegrationDocumentWorkerError || error instanceof IntegrationFileWorkerError) {
          fail(error.code, error.message, { status: error.status, cause: error });
        }
        throw error;
      }
      if (content.status === 404) notFound("Artifact");
      if (content.status === 410) {
        fail("ARTIFACT_CONTENT_GONE", "Artifact content is no longer available.", { status: 410 });
      }
      if (content.status === 416) {
        fail("RANGE_NOT_SATISFIABLE", "Artifact content range is not satisfiable.", { status: 416 });
      }
      return Object.freeze({
        schemaVersion: "aginti-artifact-content-v1",
        artifactId,
        filename: record.filename,
        mime: record.mime,
        totalBytes: record.bytes,
        sha256: record.sha256,
        start: content.start,
        end: content.end,
        partial: content.start !== 0 || content.end !== record.bytes - 1,
        metadataOnly: payload.metadataOnly === true,
        body: content.body,
        cleanup: content.cleanup,
      });
    },

    async waitForIdle() {
      await waitForIdleInternal();
    },
  });
  SESSION_BRAND.add(service);
  SESSION_METADATA.set(service, Object.freeze({ testOnly, modelProvider: analysisRunner.attestation?.provider, startDrain }));
  return service;
}

// One cleanup owns the resources. Timed-out callers unsubscribe even if the
// worker stays stalled indefinitely. Only live waiters retain a timer or callback.
export function createAnalysisDrainTask(cleanup, onTimeout) {
  const done = Promise.resolve().then(cleanup);
  const waiters = new Set();
  let settled = false;
  function finish() {
    settled = true;
    for (const notify of waiters) notify();
    waiters.clear();
  }
  done.then(finish, finish);
  function wait(timeoutMs) {
    if (settled) return done;
    return new Promise((resolve, reject) => {
      const notify = () => { clearTimeout(timer); resolve(done); };
      const timer = setTimeout(() => {
        waiters.delete(notify);
        onTimeout?.();
        reject(new IntegrationAnalysisSessionError("ANALYSIS_DRAIN_TIMEOUT",
          "Durable analysis service did not drain within its bounded deadline.", { status: 504 }));
      }, timeoutMs);
      waiters.add(notify);
    });
  }
  return { done, wait };
}

export async function closeIntegrationAnalysisSessionResources(service, timeoutMs) {
  try {
    await service.close({ mode: "abort", timeoutMs });
  } catch (error) {
    const metadata = SESSION_METADATA.get(service);
    if (error?.code !== "ANALYSIS_DRAIN_TIMEOUT" || !metadata) throw error;
    // The composition owns this unbounded join. Its callers have independent
    // deadlines, and coordinator descriptors stay open until the drain finishes.
    await metadata.startDrain("abort").done;
  }
}

export function integrationAnalysisSessionModelLabel(value) {
  // A display label is derived from the AgInTi-owned runner, never API input.
  return SESSION_METADATA.get(value)?.modelProvider === "deepseek" ? "AI" : "LocalLLM";
}

export function assertIntegrationAnalysisSessionService(value, { allowTestOnly = false } = {}) {
  if (!value || !SESSION_BRAND.has(value)) throw new TypeError("integration analysis session service is not AgInTi-owned");
  if (!allowTestOnly && SESSION_METADATA.get(value)?.testOnly === true) {
    throw new TypeError("test-only integration analysis session service is not production-capable");
  }
  return value;
}

export function createIntegrationAnalysisSessionService(value = {}) {
  const options = exact(
    value,
    [
      "analysisRunner", "plannerActivation", "stateRoot", "statePersistenceMode", "documentWorkerClient",
      "fileWorkerClient", "visionClient", "visionActivation",
    ],
    ["analysisRunner", "plannerActivation", "statePersistenceMode"],
    "analysis session service configuration"
  );
  return createService(options, { testOnly: false });
}

export function createTestOnlyIntegrationAnalysisSessionService(value = {}) {
  const options = exact(
    value,
    [
      "analysisRunner", "stateRoot", "statePersistenceMode", "now", "activationProof", "searchEnabled",
      "documentWorkerClient", "documentWorkerEnabled", "visionClient", "visionActivation",
      "fileWorkerClient", "fileWorkerEnabled",
      "attachmentBufferLifecycle", "beforeAttachmentRetryCreate", "attachmentStoragePolicy",
      "attachmentStatfs", "beforeStartupRecoveryScope",
    ],
    ["analysisRunner", "stateRoot"],
    "test analysis session service configuration"
  );
  return createService(options, { testOnly: true });
}
