import { test, expect, type Page } from "@playwright/test";
import { modelEvidence } from "../lib/model-evidence";

const workspaces = ["a", "b"].map((id) => ({
  id,
  name: `Workspace ${id}`,
  role: "owner",
  balance_milli: 0,
}));
const projects = Array.from({ length: 41 }, (_, i) => ({
  id: `p${i}`,
  name: `Project ${i}`,
  description: "Synthetic browser fixture",
  created_at: "2026-09-10T00:00:00Z",
}));

test("model search evidence stays bounded with escaped multilingual text", () => {
  const output = modelEvidence({
    mode: "keyword",
    notice: "Semantic search timed out; showing keyword evidence.",
    incomplete_processing: true,
    results: Array.from({ length: 60 }, (_, i) => ({
      asset_id: `a${i}`,
      asset_name: "Synthetic",
      start_us: 0,
      end_us: 1_000_000,
      processing_status: "partial",
      has_thumbnail: false,
      evidence: Array.from({ length: 60 }, (_, j) => ({
        observation_id: `o${i}-${j}`,
        description: '\\"漢字🙂'.repeat(800),
        kind: "speech",
        start_us: 0,
        end_us: 1_000_000,
      })),
    })),
  });
  expect(
    new TextEncoder().encode(JSON.stringify(output)).length,
  ).toBeLessThanOrEqual(8000);
  expect(output.truncated).toBe(true);
  expect(output.incomplete_processing).toBe(true);
  expect(output.mode).toBe("keyword");
  expect(output.notice).toContain("Semantic search timed out");
  expect(output.results[0].evidence[0].observation_id).toBe("o0-0");
});

function fixtureAsset(
  id: string,
  categories: { id: string; name: string }[] = [],
) {
  return {
    id,
    project_id: "p0",
    name: `Synthetic ${id}`,
    status: "ready",
    duration_us: 12_000_000,
    has_preview: false,
    has_thumbnail: false,
    source_size: 100,
    can_retry: false,
    timelines: [],
    organization: {
      state: "organized",
      categories: categories.map((category) => ({
        ...category,
        evidence_count: 1,
      })),
      category_total: categories.length,
      has_more: false,
      run_id: "synthetic-run",
    },
  };
}

function fixtureSettings(storageRoot = "/fixture/storage") {
  return {
    storage_root: storageRoot,
    output_root: "/fixture/exports",
    disk_free_bytes: 1024 ** 3,
    minimum_free_bytes: 256 * 1024 ** 2,
    usable_storage_bytes: 768 * 1024 ** 2,
    export_disk_free_bytes: 1024 ** 3,
    export_usable_storage_bytes: 768 * 1024 ** 2,
    export_storage_separate_volume: false,
    workspace_file_count: 4,
    workspace_project_count: 2,
    workspace_uploaded_file_count: 3,
    workspace_uploaded_source_bytes: 300_000_000,
    source_roots: [],
    gemini_configured: false,
    gemini_model: "synthetic",
    transcription_model: "tiny",
    embedding_model: "synthetic",
    compute_backend: "local",
    temporal_connected: true,
    media_tools_available: true,
    balance_milli: 0,
    credits_per_minute: 1,
    max_analysis_credits: 120,
  };
}

async function fixture(
  page: Page,
  library: ReturnType<typeof fixtureAsset>[] = [],
) {
  await page.route("**/api/**", async (route) => {
    const url = new URL(route.request().url());
    let body: unknown = [];
    if (url.pathname.endsWith("/auth/me"))
      body = { id: "u", name: "Synthetic QA", email: "fixture@example.com" };
    else if (url.pathname.endsWith("/workspaces")) body = workspaces;
    else if (url.pathname.endsWith("/projects")) {
      const offset = Number(url.searchParams.get("offset") || 0);
      const limit = Number(url.searchParams.get("limit") || 40);
      body = {
        items: projects.slice(offset, offset + limit),
        total: projects.length,
      };
    } else if (url.pathname.endsWith("/assets")) {
      const category = url.searchParams.get("category");
      const matching = library.filter((asset) =>
        category === "uncategorized"
          ? asset.organization.categories.length === 0
          : !category ||
            asset.organization.categories.some((item) => item.id === category),
      );
      const offset = Number(url.searchParams.get("offset") || 0);
      const limit = Number(url.searchParams.get("limit") || 40);
      body = {
        items: matching.slice(offset, offset + limit),
        total: matching.length,
      };
    } else if (url.pathname.endsWith("/organization")) {
      const categories = new Map<
        string,
        { id: string; name: string; asset_count: number }
      >();
      for (const asset of library) {
        for (const category of asset.organization.categories) {
          const current = categories.get(category.id);
          categories.set(category.id, {
            id: category.id,
            name: category.name,
            asset_count: (current?.asset_count || 0) + 1,
          });
        }
      }
      const categorized = library.filter(
        (asset) => asset.organization.categories.length > 0,
      ).length;
      body = {
        categories: [...categories.values()],
        category_total: categories.size,
        has_more: false,
        total_assets: library.length,
        categorized_assets: categorized,
        uncategorized_assets: library.length - categorized,
        processing_assets: 0,
        partial_assets: 0,
        not_analyzed_assets: 0,
        analysis_configured: true,
      };
    } else if (url.pathname.endsWith("/exports"))
      body = { items: [], total: 0 };
    else if (url.pathname.endsWith("/storage-capacity")) {
      const settings = fixtureSettings();
      body = {
        disk_free_bytes: settings.disk_free_bytes,
        minimum_free_bytes: settings.minimum_free_bytes,
        usable_storage_bytes: settings.usable_storage_bytes,
      };
    } else if (url.pathname.endsWith("/settings")) body = fixtureSettings();
    else if (url.pathname.endsWith("/usage"))
      body = { unique_source_duration_us: 0, metrics: [], ledger: [] };
    else if (url.pathname.endsWith("/events")) {
      await route.fulfill({
        contentType: "text/event-stream",
        body: "data: []\n\n",
      });
      return;
    }
    await route.fulfill({ json: body });
  });
  await page.goto("/app");
}

test("request deadlines release stalled library reads and allow a keyboard retry", async ({
  page,
}) => {
  await page.clock.install();
  await fixture(page, [fixtureAsset("recovered")]);
  // Avoid job notifications starting a second refresh during this controlled read.
  await page.route("**/events?**", (route) =>
    route.fulfill({ contentType: "text/event-stream", body: ": waiting\n\n" }),
  );
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  let reads = 0;
  await page.route("**/projects/p0/assets?**", async (route) => {
    reads++;
    if (reads === 1) {
      await gate;
      await route
        .fulfill({ json: { items: [fixtureAsset("late")], total: 1 } })
        .catch(() => {});
    } else await route.fallback();
  });
  try {
    await page.locator(".workspace-project-row").first().click();
    await expect.poll(() => reads).toBe(1);
    await page.clock.fastForward(30_001);
    const panel = page.getByRole("tabpanel");
    await expect(panel.locator(".organization-unavailable")).toContainText(
      "Loading took too long",
    );
    expect(reads).toBe(1);
    const retry = panel.getByRole("button", { name: "Try again", exact: true });
    await retry.focus();
    await retry.press("Enter");
    await expect(
      page.getByRole("heading", { name: "Synthetic recovered", exact: true }),
    ).toBeVisible();
    expect(reads).toBe(2);
    release();
    await expect(
      page.getByRole("heading", { name: "Synthetic late", exact: true }),
    ).toHaveCount(0);
    await expect(panel.locator(".organization-unavailable")).toHaveCount(0);
  } finally {
    release();
  }
});

for (const status of [200, 503]) {
  test(`request deadlines include stalled ${status} response bodies and keep Settings recoverable`, async ({
    page,
  }) => {
    await page.clock.install();
    // Model headers arriving successfully but JSON never finishing. Browser fetch
    // rejects body reads on abort; this stream keeps that same transport contract.
    await page.addInitScript((status) => {
      const original = window.fetch;
      let stalled = false;
      window.fetch = async (input, options) => {
        if (!stalled && String(input).endsWith("/settings")) {
          stalled = true;
          return new Response(
            new ReadableStream({
              start(controller) {
                controller.enqueue(
                  new TextEncoder().encode('{"storage_root":'),
                );
                options?.signal?.addEventListener(
                  "abort",
                  () => controller.error(options.signal?.reason),
                  { once: true },
                );
              },
            }),
            { status, headers: { "Content-Type": "application/json" } },
          );
        }
        return original(input, options);
      };
    }, status);
    await fixture(page);
    await page
      .getByRole("link", { name: "Settings & usage", exact: true })
      .click();
    await expect(
      page.getByText("Loading workspace settings…", { exact: true }),
    ).toBeVisible();
    await page.clock.fastForward(30_001);
    const settings = page.locator(".settings-view");
    await expect(settings.getByRole("alert")).toContainText(
      "Loading took too long",
    );
    const refresh = page.getByRole("button", { name: "Refresh", exact: true });
    await expect(refresh).toBeEnabled();
    await refresh.focus();
    await refresh.press("Enter");
    await expect(
      page.getByRole("heading", { name: "Storage", exact: true }),
    ).toBeVisible();
    // A completed request's timer must not turn a later refresh into a failure.
    await page.clock.fastForward(60_001);
    await expect(settings.getByRole("alert")).toHaveCount(0);
    await expect(refresh).toBeEnabled();
  });
}

for (const operation of ["collection", "export"] as const) {
  test(`request deadlines leave stalled ${operation} writes uncertain without resubmitting`, async ({
    page,
  }) => {
    await page.clock.install();
    await fixture(page, [fixtureAsset("source")]);
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let writes = 0;
    const endpoint =
      operation === "collection"
        ? "**/projects/p0/collections"
        : "**/exports/synthetic-export/start";
    await page.route(endpoint, async (route) => {
      if (route.request().method() !== "POST") return route.fallback();
      writes++;
      await gate;
      await route.fulfill({ json: { id: "late-success" } }).catch(() => {});
    });
    await page.route("**/projects/p0/export-preview", (route) =>
      route.fulfill({
        json: {
          id: "synthetic-export",
          notice: "Synthetic preview",
          entries: [],
          estimated_bytes: 10,
          output_folder: "/synthetic/export",
        },
      }),
    );
    try {
      await page.locator(".workspace-project-row").first().click();
      await page
        .getByRole("tab", {
          name: operation === "collection" ? "Collections" : "Exports",
          exact: true,
        })
        .click();
      await page
        .getByRole("button", {
          name: operation === "collection" ? "New collection" : "Worklog JSON",
          exact: true,
        })
        .click();
      const dialog = page.getByRole("dialog", {
        name: operation === "collection" ? "New collection" : "Review export",
      });
      if (operation === "collection")
        await dialog
          .getByRole("textbox", { name: "Name", exact: true })
          .fill("Retained draft");
      const submit = dialog.getByRole("button", {
        name: operation === "collection" ? "Create collection" : "Start export",
        exact: true,
      });
      await submit.click();
      await expect.poll(() => writes).toBe(1);
      await page.clock.fastForward(30_001);
      await expect(
        dialog.getByRole("button", {
          name: operation === "collection" ? "Creating…" : "Starting…",
          exact: true,
        }),
      ).toBeDisabled();
      await page.clock.fastForward(30_001);
      await expect(dialog.getByRole("alert")).toContainText(
        "may still have completed",
      );
      await expect(dialog.getByRole("alert")).toContainText(
        "Check the current state before trying again",
      );
      await expect(submit).toBeEnabled();
      if (operation === "collection")
        await expect(
          dialog.getByRole("textbox", { name: "Name", exact: true }),
        ).toHaveValue("Retained draft");
      release();
      await page.clock.fastForward(60_001);
      expect(writes).toBe(1);
      await expect(dialog).toBeVisible();
      await expect(dialog.getByRole("alert")).toBeVisible();
    } finally {
      release();
    }
  });
}

for (const failed of ["collections", "exports"] as const) {
  test(`project panels stay independent when ${failed} fails and another panel stalls`, async ({
    page,
  }) => {
    await fixture(page, [fixtureAsset("available")]);
    const held = failed === "collections" ? "exports" : "collections";
    const label = failed === "collections" ? "Collections" : "Exports";
    let fail = true;
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const counts = { assets: 0, collections: 0, exports: 0, organization: 0 };
    page.on("request", (request) => {
      const part = new URL(request.url()).pathname.split("/").pop();
      if (part && part in counts) counts[part as keyof typeof counts]++;
    });
    const contents = (kind: "collections" | "exports") =>
      kind === "collections"
        ? [{ id: "c", name: "Recovered collection", instructions: "Synthetic" }]
        : {
            items: [
              {
                id: "e",
                name: "Recovered export",
                state: "completed",
                created_at: "2026-11-09T14:00:00Z",
                provenance: {},
              },
            ],
            total: 1,
          };
    await page.route(`**/projects/p0/${failed}*`, (route) =>
      route.fulfill(
        fail
          ? { status: 503, json: { detail: `Synthetic ${failed} outage` } }
          : { json: contents(failed) },
      ),
    );
    await page.route(`**/projects/p0/${held}*`, async (route) => {
      await gate;
      await route.fulfill({ json: contents(held) }).catch(() => {});
    });
    try {
      await page.locator(".workspace-project-row").first().click();
      await expect(
        page.getByRole("heading", { name: "Synthetic available", exact: true }),
      ).toBeVisible({ timeout: 5000 });
      await expect(
        page.locator(".organization-asset-grid"),
      ).not.toHaveAttribute("inert", "");
      await page.getByRole("tab", { name: label, exact: true }).click();
      const panel = page.getByRole("tabpanel");
      await expect(panel.getByRole("alert")).toContainText(
        `Synthetic ${failed} outage`,
      );
      await expect(panel.getByRole("alert")).toContainText(
        "haven’t loaded yet",
      );
      await expect(panel.locator(".empty-state")).toHaveCount(0);
      const before = { ...counts };
      fail = false;
      await panel
        .getByRole("button", { name: `Retry ${failed}`, exact: true })
        .focus();
      await panel
        .getByRole("button", { name: `Retry ${failed}`, exact: true })
        .press("Enter");
      await expect(
        panel.getByRole("heading", {
          name:
            failed === "collections"
              ? "Recovered collection"
              : "Recovered export",
        }),
      ).toBeVisible();
      await expect(panel.getByRole("alert")).toHaveCount(0);
      await expect(panel).toBeFocused();
      expect(counts[failed]).toBe(before[failed] + 1);
      for (const key of Object.keys(counts) as (keyof typeof counts)[])
        if (key !== failed) expect(counts[key]).toBe(before[key]);
      release();
      await page
        .getByRole("tab", {
          name: held === "collections" ? "Collections" : "Exports",
          exact: true,
        })
        .click();
      await expect(
        panel.getByRole("heading", {
          name:
            held === "collections"
              ? "Recovered collection"
              : "Recovered export",
        }),
      ).toBeVisible();
    } finally {
      release();
    }
  });
}

test("project refresh retains failed panels, labels stale content, and recovers independently", async ({
  page,
}) => {
  const coast = { id: "coast", name: "Coastline" };
  const library = [fixtureAsset("first", [coast])];
  await fixture(page, library);
  let outage = false;
  let footageOutage = false;
  let version = 1;
  await page.route("**/projects/p0/collections", (route) =>
    route.fulfill(
      outage
        ? { status: 503, json: { detail: "Synthetic collection outage" } }
        : {
            json: [
              {
                id: "c",
                name: `Collection version ${version}`,
                instructions: "Synthetic",
              },
            ],
          },
    ),
  );
  await page.route("**/projects/p0/exports?**", (route) =>
    route.fulfill(
      outage
        ? { status: 503, json: { detail: "Synthetic export outage" } }
        : {
            json: {
              items: [
                {
                  id: "e",
                  name: `Export version ${version}`,
                  state: "completed",
                  created_at: "2026-11-09T14:00:00Z",
                  provenance: {},
                },
              ],
              total: 1,
            },
          },
    ),
  );
  await page.route("**/projects/p0/organization", (route) =>
    outage
      ? route.fulfill({
          status: 503,
          json: { detail: "Synthetic category outage" },
        })
      : route.fallback(),
  );
  await page.route("**/projects/p0/assets?**", (route) =>
    footageOutage
      ? route.fulfill({
          status: 503,
          json: { detail: "Synthetic footage outage" },
        })
      : route.fallback(),
  );
  await page.locator(".workspace-project-row").first().click();
  const panel = page.getByRole("tabpanel");
  await expect(
    page.getByRole("heading", { name: "Synthetic first", exact: true }),
  ).toBeVisible();
  await page.getByRole("tab", { name: "Collections", exact: true }).click();
  await expect(
    panel.getByRole("heading", { name: "Collection version 1" }),
  ).toBeVisible();
  await page.getByRole("tab", { name: "Exports", exact: true }).click();
  await expect(
    panel.getByRole("heading", { name: "Export version 1" }),
  ).toBeVisible();
  outage = true;
  library.push(fixtureAsset("new", [coast]));
  await page.getByRole("tab", { name: "Library", exact: true }).click();
  await page.getByRole("button", { name: "Coastline 1", exact: true }).click();
  await expect(
    page.getByRole("heading", { name: "Synthetic new", exact: true }),
  ).toBeVisible();
  await expect(page.locator(".organization-asset-grid")).not.toHaveAttribute(
    "inert",
    "",
  );
  await expect(
    page.getByText(
      "AI organization could not refresh. Showing the last loaded categories.",
    ),
  ).toBeVisible();
  for (const [tab, singular] of [
    ["Collections", "Collection"],
    ["Exports", "Export"],
  ]) {
    await page.getByRole("tab", { name: tab, exact: true }).click();
    await expect(panel.getByRole("alert")).toContainText(
      `Showing the last loaded ${tab.toLowerCase()}.`,
    );
    await expect(
      panel.getByRole("heading", { name: `${singular} version 1` }),
    ).toBeVisible();
    await expect(panel.locator(".empty-state")).toHaveCount(0);
  }
  await page.screenshot({
    path: test.info().outputPath("refresh-desktop.png"),
  });
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(
    panel.getByRole("button", { name: "Retry exports", exact: true }),
  ).toBeVisible();
  expect(
    await page.evaluate(() => document.documentElement.scrollWidth),
  ).toBeLessThanOrEqual(390);
  await page.screenshot({ path: test.info().outputPath("refresh-mobile.png") });
  await page.setViewportSize({ width: 1440, height: 1000 });
  outage = false;
  version = 2;
  await panel
    .getByRole("button", { name: "Retry exports", exact: true })
    .click();
  await expect(
    panel.getByRole("heading", { name: "Export version 2" }),
  ).toBeVisible();
  await expect(panel.getByRole("alert")).toHaveCount(0);
  await page.getByRole("tab", { name: "Collections", exact: true }).click();
  await expect(panel.getByRole("alert")).toBeVisible();
  await panel
    .getByRole("button", { name: "Retry collections", exact: true })
    .click();
  await expect(
    panel.getByRole("heading", { name: "Collection version 2" }),
  ).toBeVisible();
  await expect(panel.getByRole("alert")).toHaveCount(0);
  footageOutage = true;
  version = 3;
  await page.getByRole("tab", { name: "Library", exact: true }).click();
  await page
    .getByRole("button", { name: "All footage 1", exact: true })
    .click();
  await expect(
    panel.getByText(/This footage view could not load\./),
  ).toBeVisible();
  await expect(page.locator(".organization-asset-grid")).toHaveAttribute(
    "inert",
    "",
  );
  await page.getByRole("tab", { name: "Collections", exact: true }).click();
  await expect(
    panel.getByRole("heading", { name: "Collection version 3" }),
  ).toBeVisible();
  await page.getByRole("tab", { name: "Library", exact: true }).click();
  footageOutage = false;
  await panel.getByRole("button", { name: "Try again", exact: true }).click();
  await expect(page.locator(".organization-asset-grid")).not.toHaveAttribute(
    "inert",
    "",
  );
  await expect(
    panel.getByText(/This footage view could not load\./),
  ).toHaveCount(0);
});

test("export paging labels retained results and ignores superseded responses", async ({
  page,
}) => {
  await fixture(page, [
    fixtureAsset("coast", [{ id: "coast", name: "Coastline" }]),
  ]);
  let phase: "failed" | "held" | "current" = "failed";
  let heldRequests = 0;
  let abortedRequests = 0;
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  page.on("requestfailed", (request) => {
    if (request.url().includes("/exports?offset=100")) abortedRequests++;
  });
  await page.route("**/projects/p0/exports?**", async (route) => {
    const older =
      new URL(route.request().url()).searchParams.get("offset") === "100";
    const snapshot = phase;
    if (older && snapshot === "failed") {
      await route.fulfill({
        status: 503,
        json: { detail: "Synthetic older-page outage" },
      });
      return;
    }
    if (older && snapshot === "held") {
      heldRequests++;
      await gate;
    }
    await route
      .fulfill({
        json: {
          items: [
            {
              id: older ? "older" : "newest",
              name: older
                ? snapshot === "held"
                  ? "Obsolete older export"
                  : "Current older export"
                : "Newest export",
              state: "completed",
              created_at: "2026-11-09T14:00:00Z",
              provenance: {},
            },
          ],
          total: 101,
        },
      })
      .catch(() => {});
  });
  try {
    await page.locator(".workspace-project-row").first().click();
    await page.getByRole("tab", { name: "Exports", exact: true }).click();
    const panel = page.getByRole("tabpanel");
    await expect(
      panel.getByRole("heading", { name: "Newest export" }),
    ).toBeVisible();
    await panel
      .getByRole("button", { name: "Older exports", exact: true })
      .click();
    await expect(panel.getByRole("alert")).toContainText(
      "Showing the last loaded exports",
    );
    await expect(panel.getByText("Page 1 of 2", { exact: true })).toBeVisible();
    await expect(
      panel.getByRole("heading", { name: "Newest export" }),
    ).toBeVisible();
    await expect(
      panel.getByRole("button", { name: "Older exports", exact: true }),
    ).toBeDisabled();
    phase = "held";
    await panel
      .getByRole("button", { name: "Retry exports", exact: true })
      .click();
    await expect.poll(() => heldRequests).toBeGreaterThan(0);
    await expect(
      panel.getByText("Refreshing exports…", { exact: true }),
    ).toBeVisible();
    phase = "current";
    await page.getByRole("tab", { name: "Library", exact: true }).click();
    await page
      .getByRole("button", { name: "Coastline 1", exact: true })
      .click();
    await page.getByRole("tab", { name: "Exports", exact: true }).click();
    await expect(
      panel.getByRole("heading", { name: "Current older export" }),
    ).toBeVisible();
    await expect(panel.getByText("Page 2 of 2", { exact: true })).toBeVisible();
    await expect.poll(() => abortedRequests).toBeGreaterThan(0);
    release();
    await expect(panel.getByRole("alert")).toHaveCount(0);
    await expect(
      panel.getByRole("heading", { name: "Obsolete older export" }),
    ).toHaveCount(0);
    await expect(
      panel.getByRole("heading", { name: "Current older export" }),
    ).toBeVisible();
  } finally {
    release();
  }
});

test("category browsing reaches past 100, retries a failed page, and previews the selected category", async ({
  page,
}, testInfo) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const categories = Array.from({ length: 103 }, (_, i) => ({
    id: `scene-${String(i).padStart(3, "0")}`,
    name: `Scene ${String(i).padStart(3, "0")}`,
    asset_count: 1,
  }));
  await fixture(
    page,
    categories.map((category, i) => fixtureAsset(`clip-${i}`, [category])),
  );
  await page.route("**/projects/p0/organization", (route) =>
    route.fulfill({
      json: {
        categories: categories.slice(0, 100),
        category_total: 103,
        has_more: true,
        total_assets: 103,
        categorized_assets: 103,
        uncategorized_assets: 0,
        processing_assets: 0,
        partial_assets: 0,
        not_analyzed_assets: 0,
        analysis_configured: true,
      },
    }),
  );
  let fail = true;
  const requested: (string | null)[] = [];
  await page.route("**/projects/p0/categories*", (route) => {
    const after = new URL(route.request().url()).searchParams.get("after");
    requested.push(after);
    if (after === "scene-049" && fail)
      return route.fulfill({
        status: 503,
        json: { detail: "Synthetic category failure" },
      });
    const rows = categories.filter((c) => !after || c.id > after);
    const items = rows.slice(0, 50);
    return route.fulfill({
      json: { items, next_cursor: rows.length > 50 ? items.at(-1)!.id : null },
    });
  });
  const previews: unknown[] = [];
  await page.route("**/projects/p0/export-preview", (route) => {
    previews.push(route.request().postDataJSON());
    return route.fulfill({
      status: 201,
      json: {
        id: "synthetic-export",
        notice: "Synthetic preview only",
        entries: [],
        estimated_bytes: 10,
        output_folder: "/synthetic/export",
      },
    });
  });
  await page.locator(".workspace-project-row").first().click();
  await page.getByRole("button", { name: "More", exact: true }).click();
  const browser = page.getByRole("group", {
    name: "Browse all categories",
    exact: true,
  });
  await expect(browser.getByRole("button", { name: /^Scene / })).toHaveCount(
    50,
  );
  await page
    .getByRole("button", { name: "Load more categories", exact: true })
    .press("Enter");
  await expect(page.getByRole("tabpanel").getByRole("alert")).toContainText(
    "Synthetic category failure",
  );
  await expect(browser.getByRole("button", { name: /^Scene / })).toHaveCount(
    50,
  );
  fail = false;
  await page
    .getByRole("button", { name: "Retry categories", exact: true })
    .press("Enter");
  await expect(browser.getByRole("button", { name: /^Scene / })).toHaveCount(
    100,
  );
  await page
    .getByRole("button", { name: "Load more categories", exact: true })
    .press("Enter");
  await expect(browser.getByRole("button", { name: /^Scene / })).toHaveCount(
    103,
  );
  await expect(browser).toBeFocused();
  await expect(
    page.getByRole("button", { name: "Load more categories", exact: true }),
  ).toHaveCount(0);
  expect(requested).toEqual([null, "scene-049", "scene-049", "scene-099"]);
  expect(
    await page.evaluate(() => document.documentElement.scrollWidth),
  ).toBeLessThanOrEqual(390);
  await page.locator(".organization-categories").screenshot({
    path: testInfo.outputPath("category-browser-mobile.png"),
  });
  await browser
    .getByRole("button", { name: "Scene 102 1", exact: true })
    .click();
  await expect(
    page.locator(".organization-asset-grid .asset-card"),
  ).toHaveCount(1);
  await expect(
    page.getByRole("heading", { name: "Synthetic clip-102", exact: true }),
  ).toBeVisible();
  await expect(
    page.getByText("Grouped by AI · Scene 102", { exact: true }),
  ).toBeVisible();
  await page
    .getByRole("button", { name: "Export category", exact: true })
    .click();
  await expect(
    page.getByRole("heading", { name: "Review export", exact: true }),
  ).toBeVisible();
  expect(previews).toEqual([{ kind: "copies", category: "scene-102" }]);
});

test("closing category browsing aborts a pending read and reopening ignores its obsolete result", async ({
  page,
}) => {
  await fixture(page, [fixtureAsset("available")]);
  await page.route("**/projects/p0/organization", (route) =>
    route.fulfill({
      json: {
        categories: [],
        category_total: 101,
        has_more: true,
        total_assets: 1,
        categorized_assets: 1,
        uncategorized_assets: 0,
        processing_assets: 0,
        partial_assets: 0,
        not_analyzed_assets: 0,
        analysis_configured: true,
      },
    }),
  );
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  let requests = 0;
  let aborted = 0;
  page.on("requestfailed", (request) => {
    if (request.url().endsWith("/categories")) aborted++;
  });
  await page.route("**/projects/p0/categories", async (route) => {
    const held = requests++ === 0;
    if (held) await gate;
    await route
      .fulfill({
        json: {
          items: [
            {
              id: held ? "obsolete" : "fresh",
              name: held ? "Obsolete" : "Fresh",
              asset_count: 1,
            },
          ],
          next_cursor: null,
        },
      })
      .catch(() => {});
  });
  try {
    await page.locator(".workspace-project-row").first().click();
    const more = page.getByRole("button", { name: "More", exact: true });
    await more.click();
    await expect.poll(() => requests).toBe(1);
    await more.click();
    await expect.poll(() => aborted).toBe(1);
    await more.click();
    const browser = page.getByRole("group", {
      name: "Browse all categories",
      exact: true,
    });
    await expect(
      browser.getByRole("button", { name: "Fresh 1", exact: true }),
    ).toBeVisible();
    release();
    await expect(
      browser.getByRole("button", { name: "Obsolete 1", exact: true }),
    ).toHaveCount(0);
    await expect(
      browser.getByRole("button", { name: "Fresh 1", exact: true }),
    ).toBeVisible();
    await page
      .getByRole("button", { name: "Refresh categories", exact: true })
      .press("Enter");
    await expect.poll(() => requests).toBe(3);
    await expect(browser.getByRole("button")).toHaveCount(1);
    await expect(browser).toBeFocused();
  } finally {
    release();
  }
});

test("category reviews retain a conflicting draft, save explicitly, refresh the library, and restore AI labels", async ({
  page,
}) => {
  const asset = {
    ...fixtureAsset("review", [{ id: "wrong", name: "Wrong" }]),
    organization: {
      ...fixtureAsset("review", [{ id: "wrong", name: "Wrong" }]).organization,
      category_review: undefined as
        | undefined
        | {
            id: string;
            version: number;
            user_id: string;
            created_at: string;
            categories: { id: string; name: string }[] | null;
          },
    },
  };
  await fixture(page, [asset]);
  await page.route("**/assets/review", (route) =>
    route.fulfill({ json: asset }),
  );
  await page.route("**/assets/review/observations?**", (route) =>
    route.fulfill({ json: { items: [], total: 0 } }),
  );
  const writes: { version: number; categories: string[] | null }[] = [];
  await page.route("**/assets/review/categories", (route) => {
    const body = route.request().postDataJSON();
    writes.push(body);
    if (writes.length === 1) {
      asset.organization.category_review = {
        id: "r1",
        version: 1,
        user_id: "u2",
        created_at: "2026-10-12T12:00:00Z",
        categories: [{ id: "road", name: "Road" }],
      };
      asset.organization.categories = [
        { id: "road", name: "Road", evidence_count: 0 },
      ];
      return route.fulfill({
        status: 409,
        json: {
          detail: "Categories changed. Reopen category review before saving.",
        },
      });
    }
    const categories =
      body.categories === null
        ? [{ id: "wrong", name: "Wrong" }]
        : body.categories.map((name: string) => ({
            id: name.toLowerCase(),
            name,
          }));
    asset.organization.categories = categories.map((c: object) => ({
      ...c,
      evidence_count: 0,
    }));
    asset.organization.category_review = {
      id: `r${body.version + 1}`,
      version: body.version + 1,
      user_id: "u",
      created_at: "2026-10-12T13:00:00Z",
      categories: body.categories === null ? null : categories,
    };
    return route.fulfill({ json: asset.organization.category_review });
  });
  await page.locator(".workspace-project-row").first().click();
  await page.locator(".asset-open").first().click();
  const panel = page.locator(".category-review");
  await panel.locator("summary").click();
  expect(writes).toHaveLength(0);
  await panel
    .getByRole("button", { name: "Edit categories", exact: true })
    .click();
  await panel.getByLabel("Categories, one per line").fill("Coast");
  await panel.getByRole("button", { name: "Save reviewed categories" }).click();
  await expect(panel.getByRole("alert")).toContainText("Categories changed");
  await expect(panel.getByLabel("Categories, one per line")).toHaveValue(
    "Coast",
  );
  await panel.getByRole("button", { name: "Cancel", exact: true }).click();
  await panel
    .getByRole("button", { name: "Edit categories", exact: true })
    .click();
  await expect(panel.getByLabel("Categories, one per line")).toHaveValue(
    "Road",
  );
  await panel.getByLabel("Categories, one per line").fill("Coast");
  await panel.getByRole("button", { name: "Save reviewed categories" }).click();
  await expect(panel.getByRole("status")).toContainText(
    "will survive new analysis",
  );
  expect(writes[1]).toEqual({ version: 1, categories: ["Coast"] });
  await page.getByRole("button", { name: "Close media review" }).click();
  await expect(page.locator(".asset-card")).toContainText(
    "Reviewed categories",
  );
  await expect(page.locator(".asset-card")).toContainText("Coast");
  await page.locator(".asset-open").first().click();
  await panel.locator("summary").click();
  await panel.getByRole("button", { name: "Use AI categories" }).click();
  await expect(panel.getByRole("status")).toContainText(
    "AI categories restored",
  );
  expect(writes[2]).toEqual({ version: 2, categories: null });
});

test("viewers can inspect category history without editing", async ({
  page,
}) => {
  const asset = fixtureAsset("review");
  await fixture(page, [asset]);
  await page.route("**/api/workspaces", (route) =>
    route.fulfill({ json: workspaces.map((w) => ({ ...w, role: "viewer" })) }),
  );
  await page.route("**/assets/review", (route) =>
    route.fulfill({ json: asset }),
  );
  await page.route("**/assets/review/observations?**", (route) =>
    route.fulfill({ json: { items: [], total: 0 } }),
  );
  await page.route("**/assets/review/category-history", (route) =>
    route.fulfill({
      json: [
        {
          id: "r1",
          version: 1,
          user_name: "Synthetic editor",
          created_at: "2026-10-12T13:00:00Z",
          categories: [],
        },
      ],
    }),
  );
  await page.reload();
  await page.locator(".workspace-project-row").first().click();
  await page.locator(".asset-open").first().click();
  const panel = page.locator(".category-review");
  await panel.locator("summary").focus();
  await page.keyboard.press("Enter");
  await expect(
    panel.getByRole("button", { name: "Edit categories", exact: true }),
  ).toHaveCount(0);
  await expect(
    panel.getByRole("button", { name: "Use AI categories" }),
  ).toHaveCount(0);
  await panel.getByRole("button", { name: "Category review history" }).click();
  await expect(panel).toContainText("Synthetic editor");
});

test("partial processing preserves usable evidence and requires an estimate and confirmation for new analysis", async ({
  page,
}) => {
  const diagnostic =
    "Provider response failed schema validation. Raw response retained.";
  const asset = {
    ...fixtureAsset("partial"),
    status: "partial",
    error: diagnostic,
    has_preview: true,
    organization: { ...fixtureAsset("partial").organization, state: "partial" },
  };
  await fixture(page, [asset]);
  await page.route("**/assets/partial", (route) =>
    route.fulfill({ json: asset }),
  );
  await page.route("**/assets/partial/observations?**", (route) =>
    route.fulfill({
      json: {
        items: [
          {
            id: "speech",
            asset_id: asset.id,
            kind: "speech",
            start_us: 0,
            end_us: 1_000_000,
            description: "Retained synthetic transcript",
            producer: "fixture",
            uncertainty: "high",
            version: 1,
            review_status: "unreviewed",
          },
        ],
        total: 1,
        offset: 0,
      },
    }),
  );
  const quote = {
    amount_milli: 1000,
    model: "synthetic",
    fingerprint: "synthetic-estimate",
    available: true,
    notice: "Synthetic quote: no provider calls.",
  };
  let estimates = 0;
  const analyses: unknown[] = [];
  await page.route("**/assets/partial/analysis-estimate", (route) => {
    estimates += 1;
    return route.fulfill({ json: quote });
  });
  await page.route("**/assets/partial/reanalyze", (route) => {
    analyses.push(route.request().postDataJSON());
    return route.fulfill({ json: { status: "queued" } });
  });
  await page.locator(".workspace-project-row").first().click();
  await expect(page.locator(".asset-card")).toContainText(
    "Your preview is available",
  );
  await expect(page.getByText(diagnostic, { exact: true })).toHaveCount(0);
  await expect(
    page.getByRole("button", { name: "Resume processing" }),
  ).toHaveCount(0);
  await page.locator(".asset-open").first().click();
  const dialog = page.getByRole("dialog");
  const notice = dialog.getByRole("region", { name: "Processing status" });
  await expect(notice).toContainText("Processing is incomplete");
  await expect(notice).toContainText(
    "starts only after confirmation and may use credits",
  );
  await expect(dialog.getByText(diagnostic, { exact: true })).toBeHidden();
  await notice.getByText("Processing details", { exact: true }).focus();
  await page.keyboard.press("Enter");
  await expect(notice.getByText(diagnostic, { exact: true })).toBeVisible();
  await expect(notice).toContainText("Footage ID: partial");
  await dialog.getByRole("button", { name: /^Worklog\b/ }).click();
  await expect(dialog.locator(".worklog-item")).toContainText(
    "Retained synthetic transcript",
  );
  await dialog.getByText("Footage details & analysis", { exact: true }).click();
  expect(estimates).toBe(0);
  expect(analyses).toHaveLength(0);
  await expect(
    dialog.getByRole("button", { name: "Resume processing" }),
  ).toHaveCount(0);
  await dialog
    .getByRole("button", { name: "Review analysis estimate" })
    .click();
  await expect(
    dialog.getByRole("button", { name: "Start new analysis" }),
  ).toBeVisible();
  expect(estimates).toBe(1);
  expect(analyses).toHaveLength(0);
  await dialog.getByRole("button", { name: "Start new analysis" }).click();
  await expect(
    dialog.getByText("New analysis queued. Corrections remain in the worklog."),
  ).toBeVisible();
  expect(analyses).toEqual([
    {
      amount_milli: quote.amount_milli,
      model: quote.model,
      fingerprint: quote.fingerprint,
    },
  ]);
});

for (const role of ["owner", "viewer"] as const) {
  test(`${role} sees recovery options appropriate to their role for canceled processing without an error`, async ({
    page,
  }) => {
    const asset = {
      ...fixtureAsset("canceled"),
      status: "canceled",
      error: null,
      can_retry: true,
    };
    await fixture(page, [asset]);
    await page.route("**/api/workspaces", (route) =>
      route.fulfill({
        json: workspaces.map((workspace) => ({ ...workspace, role })),
      }),
    );
    await page.route("**/assets/canceled", (route) =>
      route.fulfill({ json: asset }),
    );
    await page.route("**/assets/canceled/observations?**", (route) =>
      route.fulfill({ json: { items: [], total: 0, offset: 0 } }),
    );
    let retries = 0;
    await page.route("**/assets/canceled/retry", (route) => {
      retries += 1;
      return route.fulfill({ json: { status: "queued" } });
    });
    await page.reload();
    await page.locator(".workspace-project-row").first().click();
    await expect(page.locator(".asset-card")).toContainText(
      "No preview is available yet",
    );
    await expect(
      page.getByRole("button", { name: "Resume processing" }),
    ).toHaveCount(role === "owner" ? 1 : 0);
    await page.locator(".asset-open").first().click();
    const dialog = page.getByRole("dialog");
    const notice = dialog.getByRole("region", { name: "Processing status" });
    await expect(notice).toContainText("Processing was canceled");
    await expect(
      dialog.getByRole("heading", { name: "Preview unavailable" }),
    ).toBeVisible();
    await dialog
      .getByText("Footage details & analysis", { exact: true })
      .click();
    expect(retries).toBe(0);
    if (role === "owner") {
      await expect(notice).toContainText("Unfinished steps may use credits");
      await expect(notice).toContainText(
        "requests with uncertain outcomes are not repeated automatically",
      );
      await dialog.getByRole("button", { name: "Resume processing" }).click();
      await expect(
        dialog.getByText(/Processing will resume from saved progress/),
      ).toBeVisible();
      expect(retries).toBe(1);
    } else {
      await expect(notice).toContainText("Ask a workspace owner or editor");
      await expect(
        dialog.getByRole("button", { name: "Resume processing" }),
      ).toHaveCount(0);
      await expect(
        dialog.getByRole("button", { name: "Review analysis estimate" }),
      ).toHaveCount(0);
    }
  });
}

for (const kind of ["project", "workspace"] as const) {
  test(`${kind} deletion requires its name, submits once, and retains a rejected item`, async ({
    page,
  }) => {
    await fixture(page);
    const name = kind === "project" ? "Project 0" : "Workspace a";
    const path = `/api/workspaces/a${kind === "project" ? "/projects/p0" : ""}`;
    let release!: () => void;
    const pending = new Promise<void>((resolve) => {
      release = resolve;
    });
    let requests = 0;
    await page.route(`**${path}`, async (route) => {
      if (route.request().method() !== "DELETE") return route.fallback();
      requests += 1;
      await pending;
      await route.fulfill({
        status: 409,
        json: { detail: "Processing is still active. Wait for it to finish." },
      });
    });
    if (kind === "project")
      await page.locator(".workspace-project-row").first().click();
    else await page.getByRole("link", { name: "Settings & usage" }).click();
    await page
      .getByRole("button", { name: `Delete ${kind}`, exact: true })
      .click();
    const dialog = page.getByRole("dialog", {
      name: `Delete ${kind}?`,
      exact: true,
    });
    const confirmation = dialog.getByLabel(`Type the ${kind} name to confirm`);
    const submit = dialog.getByRole("button", {
      name: `Delete ${kind}`,
      exact: true,
    });
    await expect(submit).toBeDisabled();
    await confirmation.fill("A different name");
    await expect(submit).toBeDisabled();
    expect(requests).toBe(0);
    await confirmation.fill(name);
    await expect(submit).toBeEnabled();
    try {
      await submit.dblclick();
      await expect.poll(() => requests).toBe(1);
      await expect(
        dialog.getByRole("button", { name: "Deleting…", exact: true }),
      ).toBeDisabled();
      await expect(
        dialog.getByRole("button", { name: `Keep ${kind}`, exact: true }),
      ).toBeDisabled();
    } finally {
      release();
    }
    await expect(dialog.getByRole("alert")).toContainText(
      "Processing is still active",
    );
    await expect(dialog).toBeVisible();
    await expect(confirmation).toHaveValue(name);
    await expect(submit).toBeEnabled();
    expect(requests).toBe(1);
    await dialog
      .getByRole("button", { name: `Keep ${kind}`, exact: true })
      .click();
    await expect(
      page.getByRole("heading", {
        name: kind === "project" ? name : "Settings & usage",
        exact: true,
      }),
    ).toBeVisible();
    await page
      .getByRole("button", { name: `Delete ${kind}`, exact: true })
      .click();
    await expect(confirmation).toHaveValue("");
    await expect(submit).toBeDisabled();
    expect(requests).toBe(1);
  });
}

test("a completed deletion cannot redirect a newer project after browser Back", async ({
  page,
}) => {
  await fixture(page);
  let release!: () => void;
  const pending = new Promise<void>((resolve) => {
    release = resolve;
  });
  let requests = 0;
  await page.route("**/api/workspaces/a/projects/p0", async (route) => {
    if (route.request().method() !== "DELETE") return route.fallback();
    requests += 1;
    await pending;
    await route.fulfill({
      json: { deleted: true, reclaimed_bytes: 0, deleted_files: 0 },
    });
  });
  await page.locator(".workspace-project-row").first().click();
  await page
    .getByRole("button", { name: "Delete project", exact: true })
    .click();
  const dialog = page.getByRole("dialog", {
    name: "Delete project?",
    exact: true,
  });
  await dialog.getByLabel("Type the project name to confirm").fill("Project 0");
  await dialog
    .getByRole("button", { name: "Delete project", exact: true })
    .click();
  await expect.poll(() => requests).toBe(1);
  try {
    await page.goBack();
    await page.getByRole("link", { name: /Project 1\b/ }).click();
    await expect(
      page.getByRole("heading", { name: "Project 1", exact: true }),
    ).toBeVisible();
    await expect(page).toHaveURL(/\/app\?workspace=a&project=p1$/);
    const destination = page.url();
    const completed = page.waitForResponse(
      (response) =>
        response.request().method() === "DELETE" &&
        new URL(response.url()).pathname === "/api/workspaces/a/projects/p0",
    );
    release();
    await (await completed).finished();
    // Let the completed fetch and any resulting route update commit before checking.
    await page.evaluate(
      () =>
        new Promise<void>((resolve) =>
          requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
        ),
    );
    await expect(page).toHaveURL(destination);
    await expect(
      page.getByRole("heading", { name: "Project 1", exact: true }),
    ).toBeVisible();
    await expect(
      page.getByText("Project deleted.", { exact: false }),
    ).toHaveCount(0);
    expect(requests).toBe(1);
  } finally {
    release();
  }
});

test("collection additions reject stale refreshes and preserve processing warnings", async ({
  page,
}) => {
  await fixture(page);
  const collection = {
    id: "c",
    name: "Synthetic selects",
    instructions: "Find color changes",
    item_count: 0,
  };
  const suggestions = ["first", "second"].map((id) => ({
    asset_id: id,
    asset_name: id,
    start_us: 0,
    end_us: 1_000_000,
    evidence: [{ description: "Synthetic evidence" }],
  }));
  const items: object[] = [];
  let heldRequest: import("@playwright/test").Request | undefined;
  let heldAborted = false;
  page.on("requestfailed", (request) => {
    if (
      request === heldRequest &&
      request.failure()?.errorText.includes("ERR_ABORTED")
    )
      heldAborted = true;
  });
  let gets = 0,
    posts = 0;
  let release!: () => void, requested!: () => void;
  const pending = new Promise<void>((resolve) => {
    release = resolve;
  });
  const started = new Promise<void>((resolve) => {
    requested = resolve;
  });
  await page.route("**/projects/p0/collections", (route) =>
    route.fulfill({ json: [collection] }),
  );
  await page.route("**/collections/c/suggest", (route) =>
    route.fulfill({
      json: {
        suggestions,
        notice: "Semantic search timed out; showing keyword evidence.",
        incomplete_processing: true,
      },
    }),
  );
  await page.route("**/collections/c/items", async (route) => {
    if (route.request().method() === "POST") {
      posts++;
      const input = route.request().postDataJSON();
      items.push({
        ...input,
        id: input.asset_id,
        asset_name: input.asset_id,
        note: "",
      });
      await route.fulfill({ json: items.at(-1) });
      return;
    }
    gets++;
    const snapshot = [...items];
    if (gets === 2) {
      heldRequest = route.request();
      requested();
      await pending;
    }
    await route.fulfill({ json: snapshot }).catch(() => {});
  });
  await page.locator(".workspace-project-row").first().click();
  await page.getByRole("tab", { name: "Collections", exact: true }).click();
  await page.locator(".collection-card").first().click();
  await expect(
    page.getByText("No selects yet.", { exact: false }),
  ).toBeVisible();
  await page.getByRole("button", { name: "Suggest ranges" }).click();
  await expect(page.locator(".suggestion")).toHaveCount(2);
  await expect(
    page.getByText("Semantic search timed out; showing keyword evidence."),
  ).toBeVisible();
  await expect(
    page.getByText("Some footage is still unprocessed.", { exact: false }),
  ).toBeVisible();
  await page
    .locator(".suggestion")
    .first()
    .getByRole("button")
    .evaluate((button: HTMLButtonElement) => {
      button.click();
      button.click();
    });
  await started;
  await page.locator(".suggestion").first().getByRole("button").click();
  await expect(page.locator(".select-row")).toHaveCount(2);
  await expect.poll(() => heldAborted).toBe(true);
  release();
  await expect(page.locator(".select-row")).toHaveCount(2);
  expect(posts).toBe(2);
});

test("projects past the first page remain accessible", async ({ page }) => {
  await fixture(page);
  await expect(page.locator(".workspace-project-row")).toHaveCount(40);
  await page.getByRole("button", { name: "Next", exact: true }).click();
  await expect(page.locator(".workspace-project-row")).toHaveCount(1);
  await page.getByRole("link", { name: /Project 40/ }).click();
  await expect(
    page.getByRole("heading", { name: "Project 40", exact: true }),
  ).toBeVisible();
});

test("choosing an AI category filters whole files and cancels a pending search", async ({
  page,
}) => {
  await fixture(page, [
    fixtureAsset("coast", [
      { id: "coastline", name: "Coastline" },
      { id: "waves", name: "Waves" },
    ]),
    fixtureAsset("interview", [{ id: "interviews", name: "Interviews" }]),
    fixtureAsset("unlabeled"),
  ]);
  await page.locator(".workspace-project-row").first().click();
  await expect(page.locator(".asset-card")).toHaveCount(3);
  let release!: () => void;
  let requested!: () => void;
  const pending = new Promise<void>((resolve) => {
    release = resolve;
  });
  const started = new Promise<void>((resolve) => {
    requested = resolve;
  });
  let heldRequest: import("@playwright/test").Request | undefined;
  let aborted = false;
  page.on("requestfailed", (request) => {
    if (
      request === heldRequest &&
      request.failure()?.errorText.includes("ERR_ABORTED")
    )
      aborted = true;
  });
  await page.route("**/search?**", async (route) => {
    heldRequest = route.request();
    requested();
    await pending;
    await route
      .fulfill({
        json: {
          results: [],
          notice: "Stale search must stay hidden",
          incomplete_processing: false,
        },
      })
      .catch(() => {});
  });
  await page.getByLabel("Search footage").fill("spoken interview");
  await page.getByRole("button", { name: "Search", exact: true }).click();
  await started;
  const category = page.getByRole("button", { name: /^Coastline\b/ });
  const [response] = await Promise.all([
    page.waitForResponse((response) => {
      const url = new URL(response.url());
      return (
        url.pathname.endsWith("/assets") &&
        url.searchParams.get("category") === "coastline"
      );
    }),
    category.click(),
  ]);
  expect(
    (await response.json()).items.map((item: { id: string }) => item.id),
  ).toEqual(["coast"]);
  await expect(category).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByLabel("Search footage")).toHaveValue("");
  await expect(page.locator(".asset-card")).toHaveCount(1);
  await expect(page.locator(".asset-card h2")).toHaveText("Synthetic coast");
  await expect.poll(() => aborted).toBe(true);
  release();
  await expect(page.getByText("Stale search must stay hidden")).toHaveCount(0);
  await expect(page.locator(".search-result")).toHaveCount(0);
  await page.getByRole("button", { name: /^Uncategorized\b/ }).click();
  await expect(page.locator(".asset-card h2")).toHaveText(
    "Synthetic unlabeled",
  );
});

test("an open player receives preview and worklog updates without losing an edit", async ({
  page,
}) => {
  await fixture(page);
  let stage = 0,
    observation = {
      id: "o",
      asset_id: "video",
      kind: "speech",
      start_us: 0,
      end_us: 1_000_000,
      description: "Synthetic transcript",
      producer: "fixture",
      uncertainty: "high",
      version: 1,
      review_status: "unreviewed",
    };
  const asset = () => ({
    ...fixtureAsset("video"),
    id: "video",
    project_id: "p0",
    name: "Synthetic player",
    status: stage === 0 ? "queued" : stage === 1 ? "preview_ready" : "ready",
    duration_us: 12_000_000,
    has_preview: stage > 0,
    has_thumbnail: false,
    source_size: 100,
    timelines: [],
    organization: {
      ...fixtureAsset(
        "video",
        stage < 2
          ? []
          : [
              { id: "coastline", name: "Coastline" },
              { id: "waves", name: "Waves" },
            ],
      ).organization,
      state: stage < 2 ? "processing" : "organized",
    },
  });
  await page.route("**/projects/p0/assets?**", (route) =>
    route.fulfill({ json: { items: [asset()], total: 1 } }),
  );
  await page.route("**/assets/video", (route) =>
    route.fulfill({ json: asset() }),
  );
  await page.route("**/assets/video/observations?**", (route) =>
    route.fulfill({
      json: {
        items: stage > 0 ? [observation] : [],
        total: stage > 0 ? 1 : 0,
        offset: 0,
      },
    }),
  );
  await page.route("**/observations/o", async (route) => {
    observation = {
      ...observation,
      ...route.request().postDataJSON(),
      version: 2,
      review_status: "corrected",
    };
    await route.fulfill({ json: observation });
  });
  await page.locator(".workspace-project-row").first().click();
  await page.locator(".asset-open").first().click();
  await page.getByRole("button", { name: /^Worklog\b/ }).click();
  await expect(page.getByText("No observations yet")).toBeVisible();
  stage = 1;
  await page.waitForResponse((response) =>
    response.url().includes("/assets/video/observations?"),
  );
  await expect(page.locator("video")).toBeVisible();
  await expect(page.locator(".worklog-item")).toHaveCount(1);
  const selectionToggle = page.getByText("Save a selection or export a range", {
    exact: true,
  });
  await expect(page.getByLabel("Selection in seconds")).toBeHidden();
  await expect(page.getByLabel("Seek footage")).toBeHidden();
  await selectionToggle.click();
  await page.getByLabel("Selection in seconds").fill("2");
  await page.getByLabel("Selection out seconds").fill("4");
  await selectionToggle.click();
  await expect(page.getByLabel("Selection in seconds")).toBeHidden();
  await selectionToggle.click();
  await expect(page.getByLabel("Selection in seconds")).toHaveValue("2");
  await expect(page.getByLabel("Selection out seconds")).toHaveValue("4");
  await page.getByRole("button", { name: /Edit observation at/ }).click();
  await page
    .getByRole("textbox", { name: "Description", exact: true })
    .fill("Unsaved human correction");
  await (
    await page.waitForResponse((response) =>
      response.url().includes("/assets/video/observations?"),
    )
  ).finished();
  await page.evaluate(
    () =>
      new Promise<void>((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
      ),
  );
  await expect(
    page.getByRole("textbox", { name: "Description", exact: true }),
  ).toHaveValue("Unsaved human correction");
  stage = 2;
  const finalPoll = await page.waitForResponse((response) =>
    response.url().endsWith("/assets/video"),
  );
  expect((await finalPoll.json()).status).toBe("ready");
  await page.evaluate(
    () =>
      new Promise<void>((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
      ),
  );
  await expect(
    page.getByRole("textbox", { name: "Description", exact: true }),
  ).toHaveValue("Unsaved human correction");
  await expect(page.locator(".player-categories")).toContainText(
    "Coastline · Waves",
  );
  await expect(page.getByLabel("Selection in seconds")).toHaveValue("2");
  await expect(page.getByLabel("Selection out seconds")).toHaveValue("4");
  await page
    .getByRole("button", { name: "Save correction", exact: true })
    .click();
  await expect(page.getByText("Edited by user", { exact: true })).toBeVisible();
  await expect(page.locator(".worklog-item")).toContainText(
    "Unsaved human correction",
  );
  await expect(page.locator(".worklog-item")).toContainText("v2");
});

test("Worklog drafts survive collapse and filtering; Save, Cancel, and asset changes reset them", async ({
  page,
}) => {
  await fixture(page);
  const asset = {
    ...fixtureAsset("video"),
    id: "video",
    project_id: "p0",
    name: "Synthetic worklog draft",
    status: "partial",
    duration_us: 12_000_000,
    has_preview: false,
    has_thumbnail: false,
    source_size: 100,
    timelines: [],
    organization: { ...fixtureAsset("video").organization, state: "partial" },
  };
  const otherAsset = fixtureAsset("other");
  let observation = {
    id: "o",
    asset_id: "video",
    kind: "speech",
    start_us: 0,
    end_us: 1_000_000,
    description: "Original synthetic transcript",
    producer: "fixture",
    uncertainty: "high",
    version: 1,
    review_status: "unreviewed",
  };
  const corrections: unknown[] = [];
  await page.route("**/projects/p0/assets?**", (route) =>
    route.fulfill({ json: { items: [asset, otherAsset], total: 2 } }),
  );
  await page.route("**/assets/video", (route) =>
    route.fulfill({ json: asset }),
  );
  await page.route("**/assets/video/observations?**", (route) => {
    const kind = new URL(route.request().url()).searchParams.get("kind");
    const items = kind === "visual" ? [] : [observation];
    return route.fulfill({ json: { items, total: items.length, offset: 0 } });
  });
  await page.route("**/assets/other", (route) =>
    route.fulfill({ json: otherAsset }),
  );
  await page.route("**/assets/other/observations?**", (route) =>
    route.fulfill({
      json: {
        items: [
          {
            ...observation,
            id: "other-observation",
            asset_id: "other",
            description: "Different source transcript",
            start_us: 0,
            end_us: 1_000_000,
          },
        ],
        total: 1,
        offset: 0,
      },
    }),
  );
  await page.route("**/observations/o", async (route) => {
    const correction = route.request().postDataJSON();
    corrections.push(correction);
    observation = {
      ...observation,
      ...correction,
      version: 2,
      review_status: "corrected",
    };
    await route.fulfill({ json: observation });
  });
  await page.locator(".workspace-project-row").first().click();
  await page.locator(".asset-open").first().click();
  const toggle = page.getByRole("button", { name: /^Worklog\b/ });
  await toggle.click();
  await page.getByRole("button", { name: /Edit observation at/ }).click();
  const description = page.getByRole("textbox", {
    name: "Description",
    exact: true,
  });
  await description.fill("Unsaved timing correction");
  await page.getByLabel("Start seconds", { exact: true }).fill("2");
  await page.getByLabel("End seconds", { exact: true }).fill("3.5");
  await toggle.click();
  await expect(toggle).toHaveAttribute("aria-expanded", "false");
  await expect(description).toBeHidden();
  await toggle.click();
  await expect(toggle).toHaveAttribute("aria-expanded", "true");
  await expect(description).toHaveValue("Unsaved timing correction");
  await expect(page.getByLabel("Start seconds", { exact: true })).toHaveValue(
    "2",
  );
  await expect(page.getByLabel("End seconds", { exact: true })).toHaveValue(
    "3.5",
  );
  await page.getByLabel("Worklog type").selectOption("visual");
  await expect(
    page.getByRole("heading", { name: "No observations yet" }),
  ).toBeVisible();
  await page.getByLabel("Worklog type").selectOption("speech");
  await expect(description).toHaveValue("Unsaved timing correction");
  await expect(page.getByLabel("Start seconds", { exact: true })).toHaveValue(
    "2",
  );
  await expect(page.getByLabel("End seconds", { exact: true })).toHaveValue(
    "3.5",
  );
  expect(corrections).toHaveLength(0);
  await page
    .getByRole("button", { name: "Save correction", exact: true })
    .click();
  await expect
    .poll(() => corrections)
    .toEqual([
      expect.objectContaining({
        description: "Unsaved timing correction",
        start_us: 2_000_000,
        end_us: 3_500_000,
      }),
    ]);
  await expect(page.locator(".worklog-item")).toContainText(
    "Unsaved timing correction",
  );
  await expect(description).toHaveCount(0);
  await page.getByRole("button", { name: /Edit observation at/ }).click();
  await description.fill("Discard this correction");
  await page.getByLabel("Start seconds", { exact: true }).fill("4");
  await page.getByLabel("End seconds", { exact: true }).fill("5");
  await page
    .locator(".correction-form")
    .getByRole("button", { name: "Cancel", exact: true })
    .click();
  await page.getByRole("button", { name: /Edit observation at/ }).click();
  await expect(description).toHaveValue("Unsaved timing correction");
  await expect(page.getByLabel("Start seconds", { exact: true })).toHaveValue(
    "2",
  );
  await expect(page.getByLabel("End seconds", { exact: true })).toHaveValue(
    "3.5",
  );
  await description.fill("Do not carry this to another source");
  await page
    .getByRole("button", { name: "Close media review", exact: true })
    .click();
  await page.locator(".asset-open").nth(1).click();
  await page.getByRole("button", { name: /^Worklog\b/ }).click();
  await expect(description).toHaveCount(0);
  await page.getByRole("button", { name: /Edit observation at/ }).click();
  await expect(description).toHaveValue("Different source transcript");
  await expect(page.getByLabel("Start seconds", { exact: true })).toHaveValue(
    "0",
  );
  await expect(page.getByLabel("End seconds", { exact: true })).toHaveValue(
    "1",
  );
  expect(corrections).toHaveLength(1);
});

test("clearing search aborts a late response; upload validation remains readable", async ({
  page,
}) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await fixture(page, [fixtureAsset("uncategorized")]);
  await page.locator(".workspace-project-row").first().click();
  let release!: () => void;
  const pending = new Promise<void>((resolve) => {
    release = resolve;
  });
  let requested!: () => void;
  const started = new Promise<void>((resolve) => {
    requested = resolve;
  });
  await page.route("**/search?**", async (route) => {
    requested();
    await pending;
    await route
      .fulfill({
        json: {
          results: [],
          notice: "Stale result",
          incomplete_processing: false,
        },
      })
      .catch(() => {});
  });
  await page.getByLabel("Search footage").fill("old query");
  await page.getByRole("button", { name: "Search", exact: true }).click();
  await started;
  await page.getByRole("button", { name: /^Uncategorized\b/ }).click();
  release();
  await expect(page.getByLabel("Search footage")).toHaveValue("");
  await expect(page.getByText("Stale result")).toHaveCount(0);
  await expect(
    page.getByRole("button", { name: "Search", exact: true }),
  ).toBeEnabled();
  await page.route("**/upload?**", (route) =>
    route.fulfill({
      status: 422,
      json: {
        detail: [
          {
            loc: ["query", "filename"],
            msg: "Invalid filename",
            type: "value_error",
          },
        ],
      },
    }),
  );
  await page
    .getByRole("button", { name: "Import footage", exact: true })
    .first()
    .click();
  await page
    .locator("input[type=file]")
    .first()
    .setInputFiles({
      name: "synthetic.mp4",
      mimeType: "video/mp4",
      buffer: Buffer.from("synthetic validation request"),
    });
  await expect(
    page.getByText("Invalid filename", { exact: true }),
  ).toBeVisible();
  expect(errors).toEqual([]);
});

test("upload preflight ignores slow workflow health, refreshes capacity, and preserves server rejection", async ({
  page,
}) => {
  await fixture(page);
  await page.locator(".workspace-project-row").first().click();
  let settingsReads = 0,
    capacityReads = 0,
    available = 0,
    capacityFails = false;
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route("**/settings", async (route) => {
    settingsReads++;
    await gate;
    await route
      .fulfill({ json: { ...fixtureSettings(), temporal_connected: false } })
      .catch(() => {});
  });
  await page.route("**/storage-capacity", (route) => {
    capacityReads++;
    return route.fulfill(
      capacityFails
        ? { status: 503, json: { detail: "Synthetic unavailable capacity" } }
        : {
            json: {
              disk_free_bytes: available + 100,
              minimum_free_bytes: 100,
              usable_storage_bytes: available,
            },
          },
    );
  });
  const uploads: string[] = [];
  await page.route("**/upload?**", (route) => {
    const name = new URL(route.request().url()).searchParams.get("filename")!;
    uploads.push(name);
    return route.fulfill(
      name === "server-rejected.mp4"
        ? {
            status: 507,
            json: { detail: "Server storage is full; file was not accepted." },
          }
        : { status: 202, json: { asset_id: "synthetic", state: "queued" } },
    );
  });
  try {
    await page
      .getByRole("button", { name: "Import footage", exact: true })
      .first()
      .click();
    const fileInput = page.locator("input[type=file]").first();
    const file = {
      name: "synthetic.mp4",
      mimeType: "video/mp4",
      buffer: Buffer.from("Synthetic upload bytes"),
    };
    await fileInput.setInputFiles(file);
    await expect.poll(() => capacityReads).toBe(1);
    const dialog = page.getByRole("dialog");
    await expect(dialog.getByRole("alert")).toContainText(
      "Not enough server storage for this selection",
    );
    await expect(
      dialog.getByRole("button", { name: "Choose videos" }),
    ).toBeEnabled();
    expect(uploads).toEqual([]);
    expect(settingsReads).toBe(0);
    // Each selection gets a current reading rather than reusing the blocked result.
    available = 1_000_000;
    await fileInput.setInputFiles(file);
    await expect(dialog.locator(".upload-list > [role=status]")).toHaveText(
      "Uploads finished. 1 of 1 files queued for processing.",
    );
    expect(capacityReads).toBe(2);
    expect(uploads).toEqual(["synthetic.mp4"]);
    // The advisory read failing must not bypass the upload route's own storage checks.
    capacityFails = true;
    await fileInput.setInputFiles({ ...file, name: "server-rejected.mp4" });
    await expect(
      dialog.getByText("Server storage is full; file was not accepted.", {
        exact: true,
      }),
    ).toBeVisible();
    await expect(
      dialog.getByRole("button", { name: "Choose videos" }),
    ).toBeEnabled();
    expect(capacityReads).toBe(3);
    expect(settingsReads).toBe(0);
    expect(uploads).toEqual(["synthetic.mp4", "server-rejected.mp4"]);
  } finally {
    release();
  }
});

test("upload lanes keep moving while library refresh stalls without retrying rejected files", async ({
  page,
}) => {
  await fixture(page);
  await page.locator(".workspace-project-row").first().click();
  await page
    .getByRole("button", { name: "Import footage", exact: true })
    .first()
    .click();
  const names = ["first.mp4", "rejected.mp4", "third.mp4", "last.mp4"];
  const uploads: string[] = [];
  let releaseRefresh!: () => void, releaseUpload!: () => void;
  const refreshGate = new Promise<void>((resolve) => {
    releaseRefresh = resolve;
  });
  const uploadGate = new Promise<void>((resolve) => {
    releaseUpload = resolve;
  });
  const accepted = names
    .filter((name) => name !== "rejected.mp4")
    .map((name) => fixtureAsset(name));
  await page.route("**/projects/p0/assets?**", async (route) => {
    await refreshGate;
    await route
      .fulfill({ json: { items: accepted, total: accepted.length } })
      .catch(() => {});
  });
  await page.route("**/upload?**", async (route) => {
    const name = new URL(route.request().url()).searchParams.get("filename")!;
    uploads.push(name);
    if (name === "last.mp4") await uploadGate;
    await route.fulfill(
      name === "rejected.mp4"
        ? { status: 422, json: { detail: "Synthetic file rejected" } }
        : { status: 202, json: { asset_id: name, state: "queued" } },
    );
  });
  try {
    await page
      .locator("input[type=file]")
      .first()
      .setInputFiles(
        names.map((name) => ({
          name,
          mimeType: "video/mp4",
          buffer: Buffer.from("Synthetic upload bytes"),
        })),
      );
    await expect.poll(() => uploads.length).toBe(4);
    await expect(
      page.getByRole("button", { name: "Choose videos" }),
    ).toBeDisabled();
    releaseUpload();
    await expect(page.locator(".upload-list > [role=status]")).toHaveText(
      "Uploads finished. 3 of 4 files queued for processing.",
    );
    await expect(
      page.getByText("Synthetic file rejected", { exact: true }),
    ).toBeVisible();
    await expect(
      page.getByRole("button", { name: "Choose videos" }),
    ).toBeEnabled();
    releaseRefresh();
    await page
      .getByRole("dialog")
      .getByRole("button", { name: "Close", exact: true })
      .click();
    await expect(page.locator(".asset-card")).toHaveCount(3);
    expect(uploads.slice().sort()).toEqual(names.slice().sort());
  } finally {
    releaseUpload();
    releaseRefresh();
  }
});

test("stalled upload responses release lanes, preserve accepted files, and allow reselection", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.clock.install();
  await fixture(page);
  await page.locator(".workspace-project-row").first().click();
  await page
    .getByRole("button", { name: "Import footage", exact: true })
    .first()
    .click();
  const uploads: string[] = [];
  const aborted: string[] = [];
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  page.on("requestfailed", (request) => {
    if (request.url().includes("/upload?"))
      aborted.push(new URL(request.url()).searchParams.get("filename")!);
  });
  await page.route("**/upload?**", async (route) => {
    const name = new URL(route.request().url()).searchParams.get("filename")!;
    uploads.push(name);
    if (name.startsWith("stalled")) await gate;
    await route
      .fulfill({ status: 202, json: { asset_id: name, state: "queued" } })
      .catch(() => {});
  });
  const choose = (names: string[]) =>
    page
      .locator("input[type=file]")
      .first()
      .setInputFiles(
        names.map((name) => ({
          name,
          mimeType: "video/mp4",
          buffer: Buffer.from("Synthetic upload bytes"),
        })),
      );
  try {
    await choose([
      "stalled-one.mp4",
      "accepted.mp4",
      "stalled-two.mp4",
      "waiting.mp4",
    ]);
    await expect.poll(() => uploads.length).toBe(3);
    await expect(
      page.getByRole("group", { name: "accepted.mp4 upload", exact: true }),
    ).toContainText("Queued for processing");
    const row = page.getByRole("group", {
      name: "stalled-one.mp4 upload",
      exact: true,
    });
    await row
      .getByRole("button", { name: "Stop upload stalled-one.mp4", exact: true })
      .focus();
    await page.clock.fastForward(60_001);
    await expect(page.locator(".upload-list > [role=status]")).toHaveText(
      "Uploads finished. 2 of 4 files queued for processing.",
    );
    await expect(row).toContainText("check footage before reselecting");
    await expect(row).toContainText(
      "No upload progress or server confirmation for 60 seconds",
    );
    await expect(row).toBeFocused();
    await expect
      .poll(() => aborted.slice().sort())
      .toEqual(["stalled-one.mp4", "stalled-two.mp4"]);
    await expect(
      page.getByRole("button", { name: "Choose videos" }),
    ).toBeEnabled();
    expect(
      await page.evaluate(
        () =>
          !window.dispatchEvent(
            new Event("beforeunload", { cancelable: true }),
          ),
      ),
    ).toBe(false);
    expect(
      await page
        .getByRole("dialog")
        .evaluate((el) => el.scrollWidth <= el.clientWidth),
    ).toBe(true);
    await page.screenshot({
      path: test.info().outputPath("upload-inactivity-mobile.png"),
    });
    release();
    await expect(row).toContainText("check footage before reselecting");
    await choose(["replacement.mp4"]);
    await expect(page.locator(".upload-list > [role=status]")).toHaveText(
      "Uploads finished. 1 of 1 files queued for processing.",
    );
    expect(uploads.slice().sort()).toEqual([
      "accepted.mp4",
      "replacement.mp4",
      "stalled-one.mp4",
      "stalled-two.mp4",
      "waiting.mp4",
    ]);
  } finally {
    release();
  }
});

test("upload inactivity follows advancing bytes and ignores late events after completion", async ({
  page,
}) => {
  await page.clock.install();
  await page.addInitScript(() => {
    // Drive transport events independently of wall-clock network speed. No upload
    // leaves the browser; all other API reads still use the synthetic routes.
    const requests: Record<string, XMLHttpRequest> = {};
    const aborted: string[] = [];
    const sent: string[] = [];
    const send = XMLHttpRequest.prototype.send;
    const abort = XMLHttpRequest.prototype.abort;
    const open = XMLHttpRequest.prototype.open;
    const names = new WeakMap<XMLHttpRequest, string>();
    XMLHttpRequest.prototype.open = function (method, url) {
      const parsed = new URL(String(url), location.href);
      if (parsed.pathname.endsWith("/upload"))
        names.set(this, parsed.searchParams.get("filename")!);
      open.call(this, method, url, true);
    };
    XMLHttpRequest.prototype.send = function (body) {
      const name = names.get(this);
      if (!name) return send.call(this, body);
      sent.push(name);
      requests[name] = this;
    };
    XMLHttpRequest.prototype.abort = function () {
      const name = names.get(this);
      if (!name) return abort.call(this);
      aborted.push(name);
      this.dispatchEvent(new ProgressEvent("abort"));
    };
    Object.assign(window, { syntheticUploads: { requests, aborted, sent } });
  });
  await fixture(page);
  await page.locator(".workspace-project-row").first().click();
  await page
    .getByRole("button", { name: "Import footage", exact: true })
    .first()
    .click();
  await page
    .locator("input[type=file]")
    .first()
    .setInputFiles(
      ["moving.mp4", "stalled.mp4"].map((name) => ({
        name,
        mimeType: "video/mp4",
        buffer: Buffer.from("Synthetic upload bytes"),
      })),
    );
  const event = (name: string, kind: "progress" | "sent" | "load", loaded = 0) =>
    page.evaluate(
      ({ name, kind, loaded }) => {
        const { requests } = (
          window as unknown as {
            syntheticUploads: { requests: Record<string, XMLHttpRequest> };
          }
        ).syntheticUploads;
        const request = requests[name];
        if (kind === "progress")
          request.upload.dispatchEvent(
            new ProgressEvent("progress", {
              loaded,
              total: 100,
              lengthComputable: false,
            }),
          );
        else {
          request.upload.dispatchEvent(new ProgressEvent("load"));
          if (kind === "sent") return;
          Object.defineProperties(request, {
            status: { value: 202 },
            responseText: { value: '{"state":"queued"}' },
          });
          request.dispatchEvent(new ProgressEvent("load"));
        }
      },
      { name, kind, loaded },
    );
  await expect(
    page.getByRole("button", { name: "Stop upload moving.mp4", exact: true }),
  ).toBeVisible();
  await event("moving.mp4", "progress", 10);
  await event("stalled.mp4", "progress", 10);
  await page.clock.fastForward(40_000);
  await event("moving.mp4", "progress", 20);
  await event("stalled.mp4", "progress", 10); // A duplicate event is not progress.
  await page.clock.fastForward(20_001);
  const stalled = page.getByRole("group", {
    name: "stalled.mp4 upload",
    exact: true,
  });
  const moving = page.getByRole("group", {
    name: "moving.mp4 upload",
    exact: true,
  });
  await expect(stalled).toContainText("check footage before reselecting");
  await expect(moving).toContainText("Uploading");
  await event("stalled.mp4", "progress", 90);
  await event("stalled.mp4", "load");
  await expect(stalled).toContainText("check footage before reselecting");
  await page.clock.fastForward(20_000);
  await event("moving.mp4", "progress", 30);
  await page.clock.fastForward(40_000);
  await expect(moving).toContainText("Uploading");
  await event("moving.mp4", "sent");
  // The acknowledgement gets its own wait after a long progressing transfer.
  await page.clock.fastForward(59_000);
  await expect(moving).toContainText("Uploading");
  await event("moving.mp4", "load");
  await expect(page.locator(".upload-list > [role=status]")).toHaveText(
    "Uploads finished. 1 of 2 files queued for processing.",
  );
  await page.clock.fastForward(60_001);
  await expect(moving).toContainText("Queued for processing");
  const transport = await page.evaluate(() => {
    const { sent, aborted } = (
      window as unknown as {
        syntheticUploads: { sent: string[]; aborted: string[] };
      }
    ).syntheticUploads;
    return { sent, aborted };
  });
  expect(transport).toEqual({
    sent: ["moving.mp4", "stalled.mp4"],
    aborted: ["stalled.mp4"],
  });
});

test("stopping waiting and active uploads preserves accepted files and frees the queue", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await fixture(page);
  await page.locator(".workspace-project-row").first().click();
  await page
    .getByRole("button", { name: "Import footage", exact: true })
    .first()
    .click();
  const uploads: string[] = [],
    aborted: string[] = [];
  const gates = new Map<string, () => void>();
  page.on("requestfailed", (request) => {
    if (request.url().includes("/upload?"))
      aborted.push(new URL(request.url()).searchParams.get("filename")!);
  });
  await page.route("**/upload?**", async (route) => {
    const name = new URL(route.request().url()).searchParams.get("filename")!;
    uploads.push(name);
    if (name !== "replacement.mp4")
      await new Promise<void>((resolve) => gates.set(name, resolve));
    await route
      .fulfill({ status: 202, json: { asset_id: name, state: "queued" } })
      .catch(() => {});
  });
  const choose = (names: string[]) =>
    page
      .locator("input[type=file]")
      .first()
      .setInputFiles(
        names.map((name) => ({
          name,
          mimeType: "video/mp4",
          buffer: Buffer.from("Synthetic upload bytes"),
        })),
      );
  try {
    await choose(["active.mp4", "accepted.mp4", "waiting.mp4", "last.mp4"]);
    await expect
      .poll(() => uploads.slice().sort())
      .toEqual(["accepted.mp4", "active.mp4"]);
    expect(
      await page.evaluate(
        () =>
          !window.dispatchEvent(
            new Event("beforeunload", { cancelable: true }),
          ),
      ),
    ).toBe(true);
    const waitingStop = page.getByRole("button", {
      name: "Stop upload waiting.mp4",
      exact: true,
    });
    await waitingStop.focus();
    await waitingStop.press("Enter");
    const waiting = page.getByRole("group", {
      name: "waiting.mp4 upload",
      exact: true,
    });
    await expect(waiting).toBeFocused();
    await expect(waiting).toContainText("Stopped before upload");
    await expect(waitingStop).toHaveCount(0);
    await page
      .getByRole("button", { name: "Stop upload active.mp4", exact: true })
      .click();
    await expect.poll(() => aborted).toContain("active.mp4");
    await expect
      .poll(() => uploads.slice().sort())
      .toEqual(["accepted.mp4", "active.mp4", "last.mp4"]);
    gates.get("active.mp4")!(); // A late server acceptance must not become confirmed browser success.
    gates.get("accepted.mp4")!();
    await expect(
      page.getByRole("group", { name: "accepted.mp4 upload", exact: true }),
    ).toContainText("Queued for processing");
    await expect(
      page.getByRole("button", {
        name: "Stop upload accepted.mp4",
        exact: true,
      }),
    ).toHaveCount(0);
    await expect(
      page.getByRole("button", { name: "Choose videos" }),
    ).toBeDisabled();
    await page
      .getByRole("button", { name: "Stop upload last.mp4", exact: true })
      .click();
    await expect(page.locator(".upload-list > [role=status]")).toHaveText(
      "Uploads finished. 1 of 4 files queued for processing.",
    );
    await expect(
      page.getByText("Upload stopped; check footage before reselecting.", {
        exact: true,
      }),
    ).toHaveCount(2);
    await expect(
      page.getByRole("button", { name: "Choose videos" }),
    ).toBeEnabled();
    expect(
      await page.evaluate(
        () =>
          !window.dispatchEvent(
            new Event("beforeunload", { cancelable: true }),
          ),
      ),
    ).toBe(false);
    expect(
      await page
        .getByRole("dialog")
        .evaluate((el) => el.scrollWidth <= el.clientWidth),
    ).toBe(true);
    gates.get("last.mp4")!();
    await choose(["replacement.mp4"]);
    await expect(page.locator(".upload-list > [role=status]")).toHaveText(
      "Uploads finished. 1 of 1 files queued for processing.",
    );
    expect(uploads.slice().sort()).toEqual([
      "accepted.mp4",
      "active.mp4",
      "last.mp4",
      "replacement.mp4",
    ]);
    expect(errors).toEqual([]);
  } finally {
    gates.forEach((release) => release());
  }
});

for (const mobile of [false, true]) {
  test(`workspace navigation works without route responses (${mobile ? "mobile" : "desktop"})`, async ({
    page,
  }) => {
    if (mobile) await page.setViewportSize({ width: 390, height: 844 });
    await fixture(page, [fixtureAsset("source")]);
    await expect(page).toHaveURL(/\/app\?workspace=a$/);
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    // Hold all further app route payloads, but let authenticated data reads finish.
    await page.route(
      (url) => url.pathname === "/app" || url.pathname === "/app.txt",
      async (route) => {
        await gate;
        await route.continue().catch(() => {});
      },
    );
    const navigate = async (name: string) => {
      if (mobile)
        await page.getByRole("button", { name: "Open navigation" }).click();
      const link = page
        .getByRole("navigation", { name: "Workspace navigation" })
        .getByRole("link", { name, exact: true });
      await link.focus();
      await link.press("Enter");
      if (mobile) await expect(page.getByRole("dialog")).toHaveCount(0);
    };
    try {
      const project = page.locator(".workspace-project-row").first();
      await project.focus();
      await project.press("Enter");
      await expect(page).toHaveURL(/\/app\?workspace=a&project=p0$/);
      await expect(
        page.getByRole("tab", { name: "Collections", exact: true }),
      ).toBeVisible();
      await expect(
        page.getByRole("heading", { name: "Synthetic source", exact: true }),
      ).toBeVisible();
      await expect(page.locator(".workspace-content")).toBeFocused();
      await navigate("Settings & usage");
      await expect(
        page.getByRole("heading", { name: "Storage", exact: true }),
      ).toBeVisible();
      await page.goBack();
      await expect(page).toHaveURL(/project=p0$/);
      await expect(
        page.getByRole("tab", { name: "Library", exact: true }),
      ).toBeVisible();
      await page.goForward();
      await expect(page).toHaveURL(/view=settings$/);
      await navigate("Projects");
      await page
        .getByRole("navigation", { name: "Project pages" })
        .getByRole("button", { name: "Next", exact: true })
        .click();
      await expect(page).toHaveURL(/workspace=a&page=1$/);
      const last = page
        .getByRole("link")
        .filter({
          has: page.getByRole("heading", { name: "Project 40", exact: true }),
        });
      await last.click();
      await expect(page).toHaveURL(/workspace=a&project=p40&page=1$/);
      await expect(
        page.getByRole("heading", { name: "Project 40", exact: true }),
      ).toBeVisible();
      await page
        .getByRole("button", { name: "All projects", exact: true })
        .click();
      await expect(page).toHaveURL(/workspace=a&page=1$/);
      await expect(last).toBeVisible();
      await page
        .getByRole("link", { name: "RUSHES dashboard", exact: true })
        .click();
      await expect(page).toHaveURL(/workspace=a$/);
      await expect(
        page.getByRole("heading", { name: "Project 0", exact: true }),
      ).toBeVisible();
      await expect(page.locator(".workspace-content")).toBeFocused();
      expect(
        await page.evaluate(
          () => document.documentElement.scrollWidth <= innerWidth,
        ),
      ).toBe(true);
      if (mobile)
        await page.screenshot({
          path: test.info().outputPath("workspace-navigation-mobile.png"),
        });
    } finally {
      release();
    }
  });
}

test("project links keep modified-click new-tab behavior", async ({
  page,
  context,
}) => {
  await fixture(page);
  await expect(page).toHaveURL(/\/app\?workspace=a$/);
  await context.route("**/app?workspace=a&project=p0", async (route) => {
    if (!route.request().isNavigationRequest()) return route.continue();
    await route.fulfill({
      contentType: "text/html",
      body: "<title>Synthetic project tab</title><h1>Project destination</h1>",
    });
  });
  const popupPromise = context.waitForEvent("page");
  await page
    .locator(".workspace-project-row")
    .first()
    .click({ modifiers: ["ControlOrMeta"] });
  const popup = await popupPromise;
  try {
    await expect(popup).toHaveURL(/workspace=a&project=p0$/);
    await expect(popup).toHaveTitle("Synthetic project tab");
    await expect(page).toHaveURL(/\/app\?workspace=a$/);
  } finally {
    await popup.close();
  }
});

for (const mobile of [false, true]) {
  test(`workspace selection stays current with delayed navigation and data (${mobile ? "mobile" : "desktop"})`, async ({
    page,
  }) => {
    if (mobile) await page.setViewportSize({ width: 390, height: 844 });
    await fixture(page);
    await expect(page).toHaveURL(/\/app\?workspace=a$/);
    await expect(
      page.getByRole("heading", { name: "Project 0", exact: true }),
    ).toBeVisible();
    let releaseNavigation!: () => void, releaseProjects!: () => void;
    const navigation = new Promise<void>((resolve) => {
      releaseNavigation = resolve;
    });
    const projectRead = new Promise<void>((resolve) => {
      releaseProjects = resolve;
    });
    await page.route(
      (url) =>
        url.pathname.startsWith("/app") &&
        url.searchParams.get("workspace") === "b",
      async (route) => {
        await navigation;
        await route.continue().catch(() => {});
      },
    );
    await page.route("**/api/workspaces/b/projects?**", async (route) => {
      await projectRead;
      await route
        .fulfill({
          json: {
            items: [
              { ...projects[0], id: "b-project", name: "Workspace B project" },
            ],
            total: 1,
          },
        })
        .catch(() => {});
    });
    try {
      if (mobile)
        await page.getByRole("button", { name: "Open navigation" }).click();
      await page
        .getByRole("combobox", { name: "Choose workspace", exact: true })
        .selectOption("b");
      // Changing a client-side workspace must not wait for another copy of the app route.
      await expect(page).toHaveURL(/\/app\?workspace=b$/);
      await expect(page.locator(".workspace-header-context")).toHaveText(
        "Workspace b",
      );
      await expect(
        page.getByRole("heading", { name: "Project 0", exact: true }),
      ).toHaveCount(0);
      await expect(
        page.getByText("Loading projects…", { exact: true }),
      ).toBeVisible();
      if (mobile) {
        await expect(page.getByRole("dialog")).toHaveCount(0);
        await page.getByRole("button", { name: "Open navigation" }).click();
      }
      const settingsLink = page.getByRole("link", { name: "Settings & usage" });
      await expect(settingsLink).toHaveAttribute(
        "href",
        "/app?workspace=b&view=settings",
      );
      await expect(
        page.getByRole("combobox", { name: "Choose workspace", exact: true }),
      ).toHaveValue("b");
      releaseNavigation();
      // The first destination chosen after a switch must belong to the new workspace.
      await settingsLink.focus();
      await page.keyboard.press("Enter");
      await expect(page).toHaveURL(/\/app\?workspace=b&view=settings$/);
      await expect(
        page.getByRole("heading", { name: "Storage", exact: true }),
      ).toBeVisible();
      await page.goBack();
      await expect(page).toHaveURL(/\/app\?workspace=b$/);
      await page.goBack();
      await expect(page).toHaveURL(/\/app\?workspace=a$/);
      releaseProjects();
      await expect(
        page.getByRole("heading", { name: "Project 0", exact: true }),
      ).toBeVisible();
      await expect(
        page.getByRole("heading", { name: "Workspace B project", exact: true }),
      ).toHaveCount(0);
      await page.goForward();
      await expect(page).toHaveURL(/\/app\?workspace=b$/);
      await expect(
        page.getByRole("heading", { name: "Workspace B project", exact: true }),
      ).toBeVisible();
      await expect(page.locator(".workspace-project-row")).toHaveAttribute(
        "href",
        "/app?workspace=b&project=b-project",
      );
      await expect(page.locator(".workspace-content")).toBeFocused();
      expect(
        await page.evaluate(
          () => document.documentElement.scrollWidth <= window.innerWidth,
        ),
      ).toBe(true);
      if (mobile)
        await page.screenshot({
          path: test.info().outputPath("workspace-switch-mobile.png"),
        });
    } finally {
      releaseNavigation();
      releaseProjects();
    }
  });
}

test("switching workspaces discards delayed settings", async ({ page }) => {
  await fixture(page);
  let release!: () => void;
  const pending = new Promise<void>((resolve) => {
    release = resolve;
  });
  let requested!: () => void;
  const started = new Promise<void>((resolve) => {
    requested = resolve;
  });
  await page.route("**/settings", async (route) => {
    const old = route.request().url().includes("/workspaces/a/");
    if (old) {
      requested();
      await pending;
    }
    await route
      .fulfill({
        json: fixtureSettings(old ? "/fixture/old" : "/fixture/new"),
      })
      .catch(() => {});
  });
  await page.route("**/usage", (route) =>
    route.fulfill({
      json: { unique_source_duration_us: 0, metrics: [], ledger: [] },
    }),
  );
  await page.getByRole("link", { name: "Settings & usage" }).click();
  await started;
  await page
    .getByRole("combobox", { name: "Choose workspace", exact: true })
    .selectOption("b");
  await page.getByRole("link", { name: "Settings & usage" }).click();
  await expect(
    page.getByRole("heading", { name: "Storage", exact: true }),
  ).toBeVisible();
  await expect(
    page.getByText("available for new uploads", { exact: true }),
  ).toBeVisible();
  await expect(page.getByText("/fixture/new", { exact: true })).toBeHidden();
  await page.getByText("Support details", { exact: true }).click();
  await expect(page.getByText("/fixture/new", { exact: true })).toBeVisible();
  release();
  await expect(page.getByText("/fixture/old", { exact: true })).toHaveCount(0);
  await expect(page.getByText("/fixture/new", { exact: true })).toBeVisible();
});

test("footage paging preserves focus and stale category rows stay inactive after failure", async ({
  page,
}) => {
  const coast = { id: "coast", name: "Coastline" };
  const aerial = { id: "aerial", name: "Aerials" };
  const library = Array.from({ length: 41 }, (_, index) =>
    fixtureAsset(`video-${index}`, [index < 40 ? coast : aerial]),
  );
  await fixture(page, library);
  let release!: () => void;
  const pending = new Promise<void>((resolve) => {
    release = resolve;
  });
  let failCategory = true;
  await page.route("**/projects/p0/assets?**", async (route) => {
    const query = new URL(route.request().url()).searchParams;
    const offset = Number(query.get("offset") || 0);
    const category = query.get("category");
    if (offset === 40) await pending;
    if (category === coast.id && failCategory) {
      await route
        .fulfill({ status: 503, json: { detail: "Temporary footage failure" } })
        .catch(() => {});
      return;
    }
    const matching = library.filter(
      (asset) =>
        !category ||
        asset.organization.categories.some((item) => item.id === category),
    );
    await route
      .fulfill({
        json: {
          items: matching.slice(offset, offset + 40),
          total: matching.length,
        },
      })
      .catch(() => {});
  });
  await page.locator(".workspace-project-row").first().click();
  const grid = page.locator(".organization-asset-grid");
  await expect(grid.locator(".asset-card")).toHaveCount(40);
  const next = page.getByRole("button", { name: "Next", exact: true });
  const mountedGrid = await grid.elementHandle();
  const mountedNext = await next.elementHandle();
  await next.focus();
  try {
    await next.press("Enter");
    await expect(grid).toHaveAttribute("inert", "");
    await expect(grid.locator(".asset-card")).toHaveCount(40);
    await expect(next).toBeFocused();
    await expect(next).toBeDisabled();
    expect(await mountedGrid!.evaluate((element) => element.isConnected)).toBe(
      true,
    );
    expect(await mountedNext!.evaluate((element) => element.isConnected)).toBe(
      true,
    );
  } finally {
    release();
  }
  await expect(grid.locator(".asset-card")).toHaveCount(1);
  await expect(next).toBeFocused();
  await expect(grid).not.toHaveAttribute("inert", "");
  await page.getByRole("button", { name: "Coastline 40", exact: true }).click();
  await expect(
    page.getByText("This footage view could not load."),
  ).toBeVisible();
  await expect(grid).toHaveAttribute("inert", "");
  await expect(grid.locator(".asset-card")).toHaveCount(1);
  const staleOpen = grid.locator(".asset-open").first();
  await staleOpen.evaluate((button) => (button as HTMLElement).focus());
  await expect(staleOpen).not.toBeFocused();
  await expect(
    staleOpen.click({ trial: true, timeout: 300 }),
  ).rejects.toThrow();
  failCategory = false;
  await page.getByRole("button", { name: "Try again", exact: true }).click();
  await expect(grid).not.toHaveAttribute("inert", "");
  await expect(grid.locator(".asset-card")).toHaveCount(40);
  await expect(
    page.getByText("Temporary footage failure", { exact: true }),
  ).toHaveCount(0);
  await expect(page.getByText("This footage view could not load.")).toHaveCount(
    0,
  );
});

test("collection adjustment stays beside its row and restores focus after cancel and save", async ({
  page,
}) => {
  await fixture(page);
  const items = Array.from({ length: 25 }, (_, index) => ({
    id: `select-${index}`,
    asset_id: `asset-${index}`,
    asset_name: `Footage ${index}`,
    start_us: 0,
    end_us: 1_000_000,
    note: "",
  }));
  await page.route("**/projects/p0/collections", (route) =>
    route.fulfill({
      json: [
        {
          id: "c",
          name: "Synthetic selects",
          instructions: "",
          item_count: items.length,
        },
      ],
    }),
  );
  await page.route("**/collections/c/items", (route) =>
    route.fulfill({ json: items }),
  );
  let savedNote = "";
  await page.route("**/collection-items/select-24", (route) => {
    savedNote = route.request().postDataJSON().note;
    items[24].note = savedNote;
    return route.fulfill({ json: items[24] });
  });
  await page.locator(".workspace-project-row").first().click();
  await page.getByRole("tab", { name: "Collections", exact: true }).click();
  await page.locator(".collection-card").first().click();
  const row = page.locator(".select-row").last();
  const adjust = row.getByRole("button", { name: "Adjust", exact: true });
  await adjust.click();
  const form = page.getByRole("form", {
    name: "Adjust Footage 24",
    exact: true,
  });
  await expect(
    form.getByRole("checkbox", { name: "Use full source file" }),
  ).toBeFocused();
  await expect(form).toBeInViewport();
  expect(
    await row.evaluate((element) => element.nextElementSibling?.tagName),
  ).toBe("FORM");
  await form.getByRole("button", { name: "Cancel adjustment" }).click();
  await expect(adjust).toBeFocused();
  await expect(form).toHaveCount(0);
  await adjust.press("Enter");
  await form.getByLabel("Select note").fill("Keep the final frame");
  await form.getByRole("button", { name: "Save range", exact: true }).click();
  await expect(form).toHaveCount(0);
  await expect(adjust).toBeFocused();
  expect(savedNote).toBe("Keep the final frame");
});
