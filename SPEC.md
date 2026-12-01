# TraceGate v1 specification

TraceGate replays captured LLM requests locally to explain prompt-cache misses, estimate token spend, and detect regressions between a baseline and a candidate. The same deterministic TypeScript engine drives CI and the browser sandbox.

## Architecture

~~~mermaid
flowchart LR
    Files["Native or OpenAI JSONL files"] --> CLI["packages/cli<br/>check · diff · doctor"]
    Action["Reusable GitHub Action"] --> CLI
    Samples["Bundled sample incidents"] --> Web["apps/web<br/>React · Vite · Tailwind"]
    Upload["Local JSONL file"] --> Web
    CLI --> Engine
    Web --> Engine
    subgraph Engine["packages/engine · deterministic TypeScript"]
        Parse["Parse and normalize"] --> Cache["Replay exact prompt prefixes"]
        Parse --> Loops["Detect retries and tool loops"]
        Cache --> Price["Resolve token counts and price"]
        Rates["Versioned local USD rates and INR exchange rate"] --> Price
        Parse --> Gate["Compare cases and validate outputs"]
        Price --> Gate
        Loops --> Gate
    end
    Engine --> Report["CLI report and CI gate result"]
    Engine --> View["Browser diagnostics and Preview Fix estimates"]
~~~

| Component | Responsibility |
| --- | --- |
| `packages/engine` | Accept trace contents and explicit options in memory. Return records, source locations, diagnostics, measurements, and gate results. Ship pricing and perform no network, filesystem, environment, clock, or random access during analysis. |
| `packages/cli` | Read local paths and config, invoke the engine, render diagnostics and reports, and map results to exit codes. |
| `apps/web` | Provide a zero-auth static sandbox. Bundle sample incidents and pricing. Read uploads and run the same engine in a browser worker. |
| Reusable GitHub Action | Run `tracegate check` on runner-local files, append a redacted Markdown summary, and forward the exact exit code. |

V1 excludes wall-clock cache TTL expiry, LRU eviction, provider-specific routing and breakpoints, unexported chat history reconstruction, live pricing or exchange-rate queries, live provider calls, and provider-specific charges such as cache writes and hosted tools. The simulator and price model provide reproducible comparisons of captured requests.

## V1 JSONL contract

Each nonblank physical line holds one UTF-8 JSON object and represents one request attempt. Native records declare `schemaVersion: "1.0"`. Preserve encounter order. Accept LF or CRLF and one optional BOM at the beginning of the file. Keep 1-based physical line numbers through parsing, normalization, and reporting.

This JSON Schema describes the native line shape. The additional semantic checks below are part of the import contract. [JSON Schema Draft 2020-12](https://json-schema.org/draft/2020-12)

~~~json
{
  "$schema": "https://json-schema.org/draft/2020-12/schema",
  "type": "object",
  "additionalProperties": false,
  "required": ["schemaVersion", "requestId", "provider", "model", "tools", "messages"],
  "properties": {
    "schemaVersion": { "const": "1.0" },
    "requestId": { "$ref": "#/$defs/id" },
    "provider": { "$ref": "#/$defs/id" },
    "model": { "$ref": "#/$defs/id" },
    "caseId": { "$ref": "#/$defs/id" },
    "traceId": { "$ref": "#/$defs/id" },
    "sessionId": { "$ref": "#/$defs/id" },
    "parentRequestId": { "$ref": "#/$defs/id" },
    "isRetry": { "type": "boolean" },
    "tools": { "type": "array", "items": { "type": "object" } },
    "messages": { "type": "array", "items": { "type": "object" } },
    "toolCalls": {
      "type": "array",
      "items": {
        "type": "object",
        "additionalProperties": false,
        "required": ["name", "arguments"],
        "properties": {
          "name": { "$ref": "#/$defs/id" },
          "arguments": {}
        }
      }
    },
    "inputTokens": { "$ref": "#/$defs/tokens" },
    "cachedInputTokens": { "$ref": "#/$defs/tokens" },
    "outputTokens": { "$ref": "#/$defs/tokens" },
    "structuredOutput": {},
    "outputText": { "type": "string" }
  },
  "dependentRequired": {
    "inputTokens": ["outputTokens"],
    "outputTokens": ["inputTokens"],
    "cachedInputTokens": ["inputTokens", "outputTokens"]
  },
  "if": { "required": ["isRetry"], "properties": { "isRetry": { "const": true } } },
  "then": {
    "anyOf": [
      { "required": ["parentRequestId"] },
      { "required": ["sessionId"] },
      { "required": ["traceId"] }
    ]
  },
  "$defs": {
    "id": { "type": "string", "minLength": 1 },
    "tokens": { "type": "integer", "minimum": 0, "maximum": 9007199254740991 }
  }
}
~~~

~~~jsonl
{"schemaVersion":"1.0","requestId":"req-1","provider":"openai","model":"example-model","caseId":"incident-1","sessionId":"session-1","tools":[{"name":"lookup","parameters":{"type":"object","properties":{}}}],"messages":[{"role":"user","content":"Find the order."}],"inputTokens":16,"cachedInputTokens":0,"outputTokens":4,"structuredOutput":{"found":true}}
~~~

- Reject whitespace-only identifiers, reused `requestId` values within the file (first valid occurrence wins), a self-parent, duplicate JSON member names, unsafe integer counts, and cached counts greater than input counts. Match IDs exactly. An unknown version gets a diagnostic and never falls through to adapter detection.
- Preserve the recorded prompt array slices alongside their parsed values. Each source location uses the original file's line number and zero-based character offset. Tool calls are newly emitted invocations in response order. A native `arguments` value is already decoded JSON, including a string when the argument itself is a string.
- Strict import scans the whole file and rejects the run if an invalid line appears, even on line 1. `tracegate check` and `tracegate diff` default to strict mode. CLI diagnostics identify the file, exact line, and field or column where available. Blank lines never generate diagnostics.
- Browser import and CLI `--lenient` skip invalid records, retain valid ones, and show all skipped-line diagnostics in a prominent warning list. Empty, blank-only, and all-invalid files yield no analysis and CLI code `2`. Malformed UTF-8 is diagnosed on the affected physical line. If a file exceeds an input resource limit, reject the file before analysis.

### OpenAI log adapter

Accept request/response log lines containing the original JSON bodies under `request` and `response`, with an optional endpoint identifier. Detect Chat Completions from request `messages` or the response object type, and Responses from request `input` or the response object type. Reject ambiguous pairs, conflicting endpoint metadata, and response-only logs that omit the prompt. Require one complete response object per line. Exporters may log a completed streaming response, but raw event streams require aggregation before import.

| Mapping | Chat Completions | Responses |
| --- | --- | --- |
| Prompt | `request.tools` and `request.messages` | `request.tools`, then a message sequence built from `request.instructions` followed by `request.input`. Wrap a string instruction as a developer message and string input as a user message. Keep array items in their original order. This is TraceGate's normalization order. |
| Identity | Response ID for `requestId` and request model with response model as a fallback | Same mapping. A Responses continuation ID alone supplies no retry signal. |
| Usage | `usage.prompt_tokens`, `usage.prompt_tokens_details.cached_tokens`, `usage.completion_tokens` | `usage.input_tokens`, `usage.input_tokens_details.cached_tokens`, `usage.output_tokens` |
| Output | Assistant text and function calls from choice index `0`. Warn when additional choices are omitted from output inspection. | Assistant output text and function calls in recorded output order. |

The adapter sets `provider: "openai"` and `schemaVersion: "1.0"`. An export can carry explicit TraceGate case and retry metadata on its envelope. Omitted tools become `[]`. Absent or null usage becomes the all-counts-missing case. Preserve raw source spans through normalization, including Responses input items, instructions and raw string input. Give inserted wrappers fixed bytes and retain source mappings for copied spans. Decode function-call argument strings as JSON for loop detection. If an argument string is malformed, warn with its source line, retain the request for cache and cost analysis, and exclude that call from semantic matching. When a request depends on hidden history, a hosted prompt template, or an external asset, analyze the explicitly captured payload and report the coverage gap. Never fetch missing contents. [OpenAI Chat Completions reference](https://developers.openai.com/api/reference/typescript/resources/chat/subresources/completions/methods/create) · [OpenAI Responses reference](https://developers.openai.com/api/reference/resources/responses/methods/create)

## Prompt-cache simulation

1. Frame the recorded `tools` array followed by the recorded `messages` array in a fixed envelope with unambiguous delimiters. Compare the UTF-8 bytes of the retained slices and framing. Preserve internal whitespace, escaping, object key order, array order, and string contents. Ignore outer JSONL metadata and whitespace outside those slices. A changed key order can break a real prefix match, even if the parsed JSON means the same thing. [OpenAI prompt caching guide](https://developers.openai.com/api/docs/guides/prompt-caching)
2. Within one file, compare each request with earlier accepted requests in the same exact `(provider, model)` partition. Use the longest common prefix and break ties by earliest source line. A cold request has zero matched tokens and no divergence location. Cache entries persist for the replay. Baseline, candidate, and each Preview Fix replay start with independent empty caches.
3. Walk the common byte prefix back to a whole Unicode code point before recording character offsets. Report the first divergence on both the current and prior requests with physical line, zero-based source character offset in Unicode code points, and zero-based prompt character offset. For inserted framing, report the prompt offset and mark its source span synthetic. When one side ends, mark end-of-prompt on that side. For an exact match, report the terminal boundary and no divergence. The browser highlights the raw divergence and the aligned reusable breakpoint independently.
4. Use the offline four-character estimator for simulated token boundaries. A full prompt has `ceil(codePoints / 4)` estimated tokens. For a partial common prefix use the number of complete four-character groups. Round reusable tokens down to the configured block multiple, then require the result to reach `minCacheableTokens`. Production defaults are `1024` and `128` respectively. Presets, config, and CLI flags can override both values. A block size of `1` disables block alignment. An exact match can still miss the minimum or lose a partial block. The comparison is exact on recorded bytes and approximate in its conversion to token boundaries.
5. Compare canonical JSON only after the raw comparison, for diagnosis and Preview Fix. Sort object keys recursively in a deterministic ordinal order and preserve array order and string values. If the canonical structures match, an object key sequence changed, and that drift reduced reusable tokens, emit **Key-order drift broke cache despite identical semantics**. A secondary comparison that preserves key order while removing formatting distinguishes formatting-only changes. Canonicalization never feeds simulated cache lookups.

## Token counts and pricing

| Observed counts | Billing behavior |
| --- | --- |
| All three reported | Trust reported input, cached input, and output for billing, including reported zero. Set `cachedTokensSource: "reported"`. Compare reported cached tokens to the simulated split and report mismatches diagnostically. |
| Input and output reported | Apply the aligned simulated prefix ratio to reported input. Divide simulated reusable tokens by simulated full-prompt tokens and multiply by reported input, round down, and cap at the reported total. A zero denominator yields zero cached tokens. Set `cachedTokensSource: "simulated"`. |
| All counts absent | Estimate input and captured output with `ceil(chars / 4)` using Unicode code points, mark `estimated: true`, and apply the simulated split. Count output from captured text or, if absent, captured structured JSON, plus any recorded tool calls. An absent output payload contributes zero and raises a coverage diagnostic. |

Totals must be provided together. `--require-reported-tokens` requires reported input and output for every analyzed record in either CLI mode and returns `2` on violations. The cached split may still be simulated when the two totals are reported.

Each analyzed record reports its own `cacheHitRate` as `cachedInputTokens / inputTokens` using the resolved counts above. It also reports whether the simulator found a reusable prefix. The run-level cache-hit rate is token-weighted: `totalCachedInputTokens / totalInputTokens`, where each total sums the resolved counts across analyzed records. Use the same formula for any comparison cohort. A zero input-token denominator makes the rate unavailable. For example, requests with 5 of 10 and 0 of 90 tokens cached have per-request rates of 50% and 0% and a run-level rate of 5%.

Ship an offline snapshot in `packages/engine` with `pricingVersion`, `effectiveDate`, a positive fixed `usdToInrRate`, and exact `(provider, model)` entries containing uncached input, cached input, and output USD rates per million tokens. Price the baseline and candidate with the same snapshot. Cost in USD equals the sum of each token category multiplied by its rate, divided by one million. INR equals USD times the snapshot exchange rate. Use deterministic decimal arithmetic for aggregation and threshold comparisons. Round display values only after aggregation. Charge input outside the reported or simulated cached split at the standard uncached rate. Flag recorded cache-write usage as outside the v1 price model. Keep cache and loop diagnostics usable when a model price is unknown. Mark any browser projection that needs that price as unavailable. CLI comparisons with missing prices for matched cases return `2`. `effectiveDate` is provenance and never changes pricing at runtime.

## Retry and tool-loop detection

- Count explicitly marked retry attempts via `isRetry` and group them inside a session when `sessionId` is present, otherwise by `traceId`. With neither, follow `parentRequestId` to the recorded chain root. An unresolved parent can serve as the group root and produces a coverage warning. Reject parent cycles with line diagnostics. Ordinary tool continuations and repeated prompts alone supply no explicit retry signal. Count retry attempts after the initial request. More than `maxSessionRetries = 3` breaches the default cap.
- Within the same session or trace, walk emitted calls in encounter order. Identify a call by its exact tool name and recursively key-sorted JSON arguments, with arrays kept in order. A different call breaks the consecutive streak. An unmatchable call also breaks the streak. The default `maxConsecutiveToolRepeats = 2` means the third identical call breaches the cap. A separate `maxSessionToolRepeats = 6` catches the seventh identical call in the same group even when calls interleave. Without a session or trace, limit inference to the individual request. Report the trigger line, group, observed count, and limit.
- Configure limits with CLI flags or `tracegate.config.json`. A threshold breach in the candidate fails `check` by default, including breaches also present in the baseline. `--loops-warn-only` downgrades retry and loop failures to warnings. `diff` reports findings by default and enforces the same gate when `--fail-on-regression` is set.

## Baseline, candidate, and gate policy

Group requests into cases by exact `caseId`. When it is absent, derive a versioned SHA-256 `requestFingerprint` from a deterministically framed provider, model, and raw ordered prompt bytes. Label fallback matches and group identical fingerprints into one case, reporting request multiplicity. Keep fingerprint and explicit-ID namespaces separate. A prompt edit can change a fallback ID, so use explicit case IDs when tracking prompt changes across runs.

Evaluate matched cases for aggregate cost and cache-rate regressions. Include every attempt attributed to a matched case after replaying its whole trace. Report unmatched cases separately from the matched metrics. Report new candidate cases as informational findings. A missing baseline case fails `check` unless `--allow-missing-cases` is set. If valid files have no matched cases, show comparison metrics as unavailable and apply the missing-case policy.

| Default blocking rule in `check` | Test |
| --- | --- |
| Structured output | Validate the last candidate attempt for each case covered by a schema, including newly added cases. Select an explicit per-case schema or a configured default. Validate `structuredOutput` when present, including JSON null, otherwise parse `outputText` as JSON. Missing output, invalid JSON text, and schema validation failures are gate failures. Report source line, case, and instance path. |
| Cost | Matched candidate total USD spend rises by **more than 15%**. Equal threshold passes. Zero to positive fails with the percentage displayed as unavailable. Zero to zero passes. |
| Cache | The token-weighted cache-hit rate for matched candidate requests falls by **more than 10 percentage points** versus the matched baseline rate. Use resolved counts on both sides. An unavailable rate produces no cache-rate gate decision. |
| Retries and tools | A candidate exceeds an active retry or tool-loop cap. |
| Missing case | A baseline case is absent from the candidate unless the missing-case policy is relaxed. |

A run with no supplied output schema marks schema coverage as unconfigured. Use Draft 2020-12 with in-document fragment references. Reject invalid schema configuration, unresolved references, and references outside the supplied schema document as input errors. The CLI reads schemas from local files referenced by config. The engine never resolves network or filesystem paths. Rate and cost thresholds are configurable and comparisons use unrounded values. [JSON Schema Draft 2020-12](https://json-schema.org/draft/2020-12)

## CLI and GitHub Action

| Command | Contract |
| --- | --- |
| `tracegate check --baseline FILE --candidate FILE` | Replay both traces and enforce gate rules. |
| `tracegate diff --baseline FILE --candidate FILE` | Show the same diff and diagnostics. A valid diff returns `0` by default. Add `--fail-on-regression` to enforce gate rules. |
| `tracegate doctor` | Verify Node.js 22+, local pricing snapshot integrity, and bundled synthetic fixture integrity without calling a provider. Failed prerequisite or integrity checks return `2`. |

CLI flags override `tracegate.config.json`, which overrides the selected preset and built-in defaults. Expose `--config`, `--preset`, `--lenient`, `--require-reported-tokens`, `--min-cacheable-tokens`, `--cache-block-tokens`, `--max-consecutive-tool-repeats`, `--max-session-tool-repeats`, `--max-session-retries`, `--loops-warn-only`, `--allow-missing-cases`, `--max-cost-increase-pct`, and `--max-cache-hit-drop-pp` where applicable. Detect invalid flags and configuration before gate evaluation.

| Exit code | Meaning |
| --- | --- |
| `0` | Pass, healthy doctor, or valid report-only diff |
| `1` | Regression or gate failure in enforcement mode |
| `2` | Invalid input, configuration, or CLI usage |
| `3` | Unexpected internal error |

Input failures take precedence over regression decisions. An unexpected internal error returns `3` with a sanitized error. Emit a concise Markdown summary table covering status, case coverage, cost and cache deltas, schema failures, and retry or loop breaches. The reusable Action appends it to `$GITHUB_STEP_SUMMARY` for every outcome, including input failure, using unavailable values when necessary. Capture the CLI status before writing the summary and exit with that exact code. Keep raw trace values out of the summary. [GitHub job summaries](https://docs.github.com/en/actions/reference/workflows-and-actions/workflow-commands#adding-a-job-summary)

## Browser sandbox and Preview Fix

- Bundle one-click synthetic incidents that show dynamic prompt data, tool-key reorder, retry or tool-loop breaches, and structured-output regression. Use a compact cache preset in the examples so the breakpoint is visible on short prompts.
- Support local drag-and-drop and a file picker for `.jsonl`. Both use one shared upload-limits constant with `maxBytes = 5 * 1024 * 1024` and `maxLines = 25_000`. Check the byte limit before reading the file. Count physical lines while reading within that bound and reject over-limit input before JSON parsing. Blank lines count toward the limit. A trailing newline terminates the final line and does not add an extra blank line. Exact-limit files are accepted.
- Keep uploads, parsed data, and edits in browser memory. No upload data is written to `localStorage`, `sessionStorage`, IndexedDB, or any other persistent storage, or sent over the network. Reload clears the file, edits, measurements, warnings, and worker state.
- Highlight the matched prefix, the eligible cache breakpoint, and the first divergence with its exact source line and offset. Make skipped-line diagnostics visible alongside the analysis.
- Offer deterministic 1-click Preview Fix toggles where the diagnostic identifies an applicable change. Move a recognized dynamic timestamp or variable span to the tail of the same editable message, preserving its role and value. Stabilize tool JSON key order by recursively sorting keys in tool definition objects for the preview copy. Apply each toggle consistently to affected requests so the preview shows whether the updated prompts share a prefix. The live editor also allows direct tool and message edits. Keep untouched source slices byte-for-byte. Invalid edits show a diagnostic and suppress the new estimate until fixed.
- Re-run the same engine immediately on valid changes, with worker results tied to the current edit. Compare the original and preview traces with empty caches and a shared simulated billing basis. Re-estimate input and cached input for both, holding reported output or its original estimate constant. Calculate monthly USD and INR as average projected cost per request multiplied by the displayed monthly request volume. Sample incidents include a volume preset. Uploads require an explicit volume for a monthly projection. Show simulated cache-hit percentage, monthly spend, pricing version, and token provenance. Edits stay in the sandbox and never run the prompt or call a tool.

## Threat model

| Threat or trust boundary | V1 control |
| --- | --- |
| Traces may contain credentials, personal information, or untrusted instructions. | Treat contents as inert data. Process local files in memory, bundle first-party assets, and deny outbound connections from the production sandbox. No telemetry payloads, remote assets referenced by traces, or provider tool execution. Never commit real traces, keys, secrets, or `.env` files. |
| Trace values may contain markup, terminal escapes, or workflow commands. | Render trace excerpts as text. Escape control characters in CLI diagnostics. CI summaries contain counts and status rather than raw IDs, prompts, arguments, outputs, or file contents. Pass input paths as quoted arguments and avoid interpolating untrusted input into runner scripts. |
| Trace lines, prompt shapes, and schemas may consume excessive CPU or memory. | Enforce upload caps before parsing, plus bounded structural depth and work during parsing, replay, and schema evaluation. Analyze browser data in a cancellable worker with deterministic work limits, and discard stale results. Avoid replay algorithms that scan every historical prompt for every request. Report resource-limit errors explicitly. |
| JSON objects and schemas may carry hostile keys or references. | Use safe keyed containers, reject duplicate JSON keys, and never merge trace data into config or prototypes. Resolve only in-document schema references and perform bounded validation. |
| CLI paths and workflow inputs may point outside expected files. | Resolve local regular files and reject network URLs, directories, and special files. Use validated path arguments. Constrain Action inputs to the checkout after resolving links. |
| Untrusted CI submissions may tamper with baselines or leak data through logs. | Use synthetic fixtures and reviewed versions of baselines, schemas, pricing, and reusable workflow dependencies. Grant the workflow read-only repository permissions when checkout is needed. Keep summaries aggregate and exclude trace payloads from artifacts. |

## Acceptance edge cases

| Area | Required cases |
| --- | --- |
| Import | First and later invalid lines together, blank lines plus CRLF and BOM, native and both adapters, missing prompt inputs, duplicate keys and request IDs, no valid records, malformed UTF-8, partial usage, zero token counts |
| Cache | Cold start, exact repeat, early and late changes, an incomplete block, exactly the minimum, provider/model isolation, independent file replay, UTF-8 divergence inside a multibyte character, key-order-only drift and formatting-only drift |
| Cost and cache rates | Three token-source paths, reported/simulated mismatch, fixed-rate INR, zero baseline, unknown pricing, strict reporting flag, unequal request lengths, zero input-token denominator, identical preview arms |
| Loop detection | Third consecutive call, seventh interleaved repeat, fourth explicit retry, canonical argument equality, scope isolation, retry and continuation distinction, warning-only override |
| Gate | Explicit ID match, fallback fingerprint match and multiplicity, added and missing cases, threshold equality and strict breach, structured output failure, both diff modes, and all four exit codes |
| Web and CI | Exact and over-limit uploads for both caps, warnings with physical lines, sample incident selection, raw and aligned breakpoints, both Preview Fix paths, page reload clears data, no trace-dependent network or persistence, Action summary and exact exit-code forwarding |
