# Weekly product improvement workflow

RUSHES has a weekly PM and delivery review, requested by the owner on October 3,
2026. Review evidence, pick one focused improvement, implement it, test it, and
ship through the existing GitHub and Render process. Record what actually shipped
and what remains blocked.

## Planning records

- [ChatGPT Space](https://chatgpt.com/space/page_6ac1872b5cf881918a16fba790747e80)
- [Notion product and delivery](https://app.notion.com/p/3ee69b28e04f81e6944dc338d9963f22)
- [Source repository](https://github.com/ryouol/rushes)
- [Live application](https://rushes.onrender.com)

The linked Space and Notion page summarize priorities and delivery. They do not
provide automatic two-way file synchronization or grant access to local code.
The repository remains the source of truth for implementation and test evidence.
Preserve edits in each planning record and reconcile current content before
updating it.

## Cadence and responsibility

The local ChatGPT automation `rushes-weekly-product-improvements` is scheduled for
Mondays at 09:00 America/Toronto in the originating chat. It is the single scheduled
owner of this workflow. Local execution requires the computer and app to be
available. A Dot may coordinate once connected; do not create a duplicate schedule
or have two agents edit the same change concurrently. The Space contains the Dot
handoff and [connection guidance](https://learn.chatgpt.com/docs/dots/computers-and-apps).
Saving that handoff does not activate a Dot.

## Each review

1. Read repository instructions, current code, open pull requests, recent failures,
   and available user feedback. Historical audits are leads to recheck.
2. Rank opportunities by user impact, confidence, implementation effort, and cost.
   Select one bounded change with an observable before/after acceptance criterion.
3. Implement and review the change. Preserve original media, human corrections,
   tenant isolation, provider provenance, and unrelated work.
4. Test relevant behavior with isolated synthetic data and paid providers disabled.
   Run required CI and build checks. Do not claim tests passed if they were skipped.
5. Create a focused pull request and ship through the existing deployment process
   when access and checks allow. Verify the running revision and relevant behavior;
   a push, merge, or build alone is not proof of deployment.
6. Update both planning records with the issue, behavior change, evidence, PR/commit,
   release status, and next priority. Notify the owner of meaningful results,
   failures, or decisions; remain quiet when nothing actionable changed.

The owner authorized implementation, builds, and shipment of improvements. Keep
the existing documented budget. Increasing paid resources, messaging customers,
deleting original data, or changing commercial/legal policy needs separate scope.
If credentials or a required decision are missing, finish a tested, reviewable
change and record the specific blocker.

## Initial backlog

1. Current evidence across search, worklog, surrounding context, and worklog exports.
2. Clear partial-analysis status and accurate recovery actions.
3. Reviewed category corrections that survive reanalysis.
4. Resumable imports with completed-file verification.
5. Verified account recovery.

This order is informed by the September 22–23 local audit, not by customer
interviews or a current production performance benchmark.

## Current evidence acceptance policy

Run-independent observations (including notes and transcripts), human-corrected
observations, and observations from the newest analysis attempt are current.
Newest means creation time followed by run ID to break ties. A running, partial,
or failed replacement does not silently reactivate older machine claims.

Default search, worklog pagination, nearby context, and JSON/CSV worklog exports
use this policy. The observations endpoint accepts `include_history=true` to
retrieve retained rows with a `superseded` flag. Direct context links to older
observations remain available and label their citation and evidence as superseded.
No rows, original files, provenance, saved collections, or revision history are
deleted. Whole-file category reviews are stored separately from this evidence.

## Processing recovery acceptance policy

Incomplete, failed, or canceled processing explains preview availability and
retained worklog entries even when no error text was recorded. Detailed errors
and the footage ID remain available in an expandable, keyboard-accessible panel.
The UI does not infer a root cause from provider error wording or promise that a
transcript exists. Recovery eligibility comes from the API's `can_retry` field;
only workspace owners and editors receive processing controls. Resuming an
existing attempt retains progress and does not automatically repeat uncertain
provider requests. Unfinished steps may use credits. New analysis requires
reviewing an estimate and explicitly confirming it; opening recovery details
must never dispatch analysis. These notices do not change billing or job policy.

## Category review acceptance policy

Owners and editors can replace a file's complete category list, including an
empty list for Uncategorized, or explicitly restore current AI categories.
Reviews are versioned and retain the reviewer and date. A stale edit must fail
without overwriting another review. Reviewed categories survive reanalysis and
control counts, category filters, and new category export previews together.
Export previews retain the selected human review as provenance; later edits do
not rewrite an existing preview. Model observations and original files remain
unchanged. Review saves perform no inference or embedding work.

Schema 0009 adds an isolated, tenant-scoped review history table. Apply it before
deploying code that queries category reviews. Existing schema-0008 application
code can continue using the database after this additive migration. History is
retained until its source asset is explicitly deleted through the normal flow.

## Upload queue acceptance policy

Upload preflight reads current shared-disk capacity through an authenticated,
workspace-scoped endpoint without a workflow connection, export-disk probe, or
workspace usage aggregation. It uses the same reserve calculation as Settings.
Each file selection gets a fresh advisory reading: known insufficient space blocks
the selection, while an unavailable reading leaves acceptance to the upload
route's existing storage and size checks. A rejected upload remains visible and
is never automatically retried. Workflow readiness remains separate in Settings.

The two upload lanes advance and finish based on their upload responses. Library
refreshes run independently: a stalled read must not keep the batch marked as
uploading or prevent selecting another batch after the transfers settle.
Per-file success and rejection states remain visible, and refresh failures never
retry an upload. This does not add resumable transfer or change server-side
upload validation, processing, credit use, or retention.

Each waiting or active file has a keyboard-accessible Stop control. Waiting files
stop before a request is sent; active requests are aborted and their lane moves
to the next waiting file. Accepted files keep their result and are never retried
by this action. An aborted request can have an uncertain server outcome, so the
UI directs users to check footage before reselecting it. Stop does not undo an
accepted import or cancel its processing. The final active transfer settling,
including being stopped, releases the batch controls and navigation warning.

Each active upload has a 60-second inactivity deadline. Advancing uploaded bytes
reset it, including when the total size is unknown; duplicate progress events do
not. Completing the transfer starts a separate 60-second wait for the server's
response. Progressing transfers have no new total-duration limit. On expiry, abort
the browser request, release its queue lane, and explain that the server may have
accepted the file: check footage before reselecting it. Never automatically retry
or overwrite accepted results with late events. Completed, failed, and stopped
requests clear their timers. Keyboard focus remains on the upload result when its
Stop button disappears. Browser suspension can delay timer execution. This is
bounded waiting, not resumable transfer or a guarantee that server work stopped.

## Category browsing acceptance policy

The category browser must reach categories beyond the summary's first 100 and
keep their names available for footage filtering and export previews. Additional
pages use authenticated, project-scoped reads capped at 100 rows, ordered by
category ID so file-count changes cannot reorder the cursor. They use the same
current-evidence and human-review membership rules as counts, filters, and exports.
Failed reads retain loaded categories with an explicit retry. Closing the browser
aborts its pending request; reopening or Refresh categories starts a fresh list.
Browsing performs no inference, changes no memberships, and starts no export.

## Project refresh acceptance policy

Footage, collections, exports, and organization apply successful reads independently.
A failed or stalled panel must not hold up another panel's results. Each failed
panel retains its last valid content with a visible freshness notice and a retry
that reads only that panel. An initial failure must not be presented as an empty
library, collection list, or export queue. Superseded responses cannot replace newer
results, and footage from an older page or category stays inactive until the
requested view loads. Export page labels follow the displayed results. Refresh
and retry perform reads only; they never repeat an upload or paid processing.

## Workspace switching acceptance policy

Selecting a workspace updates the URL and workspace context without waiting for
another copy of the app route. Links and actions use the selected workspace while
its data loads; old project rows are not kept active. Switching resets project,
page, and Settings selection, closes mobile navigation, and preserves browser
Back/Forward history. Delayed reads from a previous workspace cannot replace the
current workspace's data. Keyboard focus moves to the current workspace content.
The server continues to authenticate and authorize every workspace API request.

Within the loaded app, project links, project paging, Settings, return controls,
and the dashboard logo update workspace views without waiting for another app
route download. Successful creation and deletion use the same navigation; URL
normalization and invalid-page correction replace history rather than adding a
new entry. Back/Forward, direct links, keyboard focus, modified-click new tabs,
and mobile menu dismissal remain usable. Links outside the workspace still use
normal page navigation. Data reads remain authenticated and can fail independently
with the existing recovery controls; navigation starts no processing.

## Request deadline acceptance policy

The browser's JSON API helper stops waiting after 30 seconds for reads and 60
seconds for writes, including time spent reading the response body. A caller's
earlier cancellation or deadline still takes effect. Completed requests clear
their timers; navigation cancellation remains distinct from a timeout.

Read timeouts expose the existing refresh/retry controls without treating missing
data as an empty result. Write timeouts release pending controls, retain drafts,
and explain that the server may still have completed the action. Users must check
the current state before submitting again. The helper never retries a request,
and stopping the browser's wait does not promise to cancel server work. Uploads
and live job streams retain their separate transfer and lifecycle controls.

## Frontend dependency acceptance policy

Dependency maintenance uses the committed lockfile and reviews upstream fixes.
CI audits the complete frontend dependency tree, including build tools, and fails
on reported high or critical advisories. The static export, type checks, and
browser regressions must still pass before shipment. A clear audit result is a
dated dependency check, not proof that the application has no vulnerabilities.
Production continues serving the exported frontend from the Python runtime.
