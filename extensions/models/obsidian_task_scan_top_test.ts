/**
 * Tests for `top` and its recipe: tomorrow's top tasks, as agreed in version 2
 * of its request. Every note here is made up.
 *
 * Run with: make test
 *
 * @module
 */
import {
  assert,
  assertEquals,
  assertMatch,
  assertRejects,
} from "jsr:@std/assert@1.0.19";
import { parse as parseYaml } from "jsr:@std/yaml@1";
import {
  type GlobalArgs,
  GlobalArgsSchema,
  localFiles,
  model,
  onlyInCloud,
  tomorrowIn,
  top,
  TopArgsSchema,
  type TopEnv,
  TopSchema,
} from "./obsidian_task_scan.ts";

const SPEC =
  "../../spec/requests/93249d02-1b63-4229-8d98-f55a3891dd9a/outcome-spec.v2.json";
const T = "2026-12-23";
const EMPTY = "No tasks are due or scheduled for tomorrow.";

/** Noon on the day before T, with the real files. */
const ENV: TopEnv = {
  now: new Date("2026-12-22T12:00:00Z"),
  timeZone: "Europe/London",
  files: localFiles,
};

async function read(path: string): Promise<string> {
  return await Deno.readTextFile(new URL(path, import.meta.url));
}

async function makeVault(files: Record<string, string>): Promise<GlobalArgs> {
  const vaultPath = await Deno.makeTempDir();
  await Deno.mkdir(`${vaultPath}/tasks`);
  for (const [path, text] of Object.entries(files)) {
    const full = `${vaultPath}/${path}`;
    await Deno.mkdir(full.slice(0, full.lastIndexOf("/")), { recursive: true });
    await Deno.writeTextFile(full, text);
  }
  return { vaultPath };
}

/** Real files, except that these path endings can't be read or opened. */
function failing(...endings: string[]): TopEnv {
  const check = (path: string) => {
    if (endings.some((e) => path.endsWith(e))) {
      throw new Error("Resource deadlock avoided (os error 11)");
    }
  };
  return {
    ...ENV,
    files: {
      ...localFiles,
      lstat: async (path) => {
        if (endings.includes("/vault itself")) check(path + "/vault itself");
        return await localFiles.lstat(path);
      },
      list: async (path) => {
        check(path);
        return await localFiles.list(path);
      },
      read: async (path) => {
        check(path);
        return await localFiles.read(path);
      },
    },
  };
}

/** The answer as the recipe engine shows it, with the shipped recipe. */
async function shown(result: { blocks: { text: string }[] }): Promise<string> {
  const recipe = JSON.parse((await recipeWorkflow()).tags.puddlerouterRecipe);
  const items = (result as unknown as Record<string, unknown[]>)[
    recipe.each.path
  ];
  if (items.length === 0) return recipe.empty;
  assert(items.length <= 20, "the engine shows only 20 items");
  const lines = items.map((item) =>
    recipe.each.line.replace(
      /\{(\w+)\}/g,
      (_: string, k: string) => String((item as Record<string, unknown>)[k]),
    )
  ).join("\n");
  return recipe.template.replace("{lines}", () => lines);
}

interface RecipeWorkflow {
  tags: { puddlerouterRecipe: string };
  inputs: { properties: Record<string, { type: string }>; required: string[] };
  jobs: Array<{
    steps: Array<{
      task: {
        type: string;
        modelIdOrName: string;
        methodName: string;
        inputs?: Record<string, unknown>;
      };
    }>;
  }>;
}

async function recipeWorkflow(): Promise<RecipeWorkflow> {
  return parseYaml(
    await read("../../workflows/workflow-obsidian-task-scan-top.yaml"),
  ) as RecipeWorkflow;
}

Deno.test("AC1: tomorrow's tasks, highest priority first, in progress before open, then file and line", async () => {
  const vault = await makeVault({
    "tasks/B.md": [
      `- [ ] lowest one ⏬ 📅 ${T}`,
      `- [ ] low one 🔽 📅 ${T}`,
      `- [ ] plain two 📅 ${T}`,
      `- [/] plain started ⏳ ${T}`,
      `- [ ] highest one 🔺 📅 ${T}`,
    ].join("\n"),
    "tasks/A.md": [
      `- [ ] medium one 🔼 ⏳ ${T}`,
      `- [ ] high one ⏫ 📅 ${T}`,
      `- [ ] plain one 📅 ${T}`,
      "- [ ] no date 🔺",
      "- [ ] due today 🔺 📅 2026-12-22",
      "- [ ] due later 🔺 📅 2026-12-24",
    ].join("\n"),
  });
  const result = await top({ count: 50 }, vault, ENV);
  assertEquals(result.tasks.map((t) => t.text), [
    "highest one",
    "high one",
    "medium one",
    "plain started",
    "plain one",
    "plain two",
    "low one",
    "lowest one",
  ]);
  assertEquals(result.tasks.map((t) => t.priority), [
    "highest",
    "high",
    "medium",
    "none",
    "none",
    "none",
    "low",
    "lowest",
  ]);
  assertEquals(result.tasks[3], {
    path: "tasks/B.md",
    line: 4,
    text: "plain started",
    priority: "none",
    inProgress: true,
    scheduled: T,
  });
});

Deno.test("AC1: asked for 5, it answers 5 of them, each with text, file, priority and date", async () => {
  const vault = await makeVault({
    "tasks/Home.md": [
      `- [ ] paint the fence 🔺 📅 ${T}`,
      `- [/] order seeds ⏫ ⏳ ${T}`,
      `- [ ] call the plumber 📅 ${T}`,
      `- [ ] a 🔽 📅 ${T}`,
      `- [ ] b 🔽 📅 ${T}`,
      `- [ ] c 🔽 📅 ${T}`,
    ].join("\n"),
  });
  const result = await top({ count: 5 }, vault, ENV);
  assertEquals(result.matched, 6);
  assertEquals(result.tasks.length, 5);
  assertEquals(
    await shown(result),
    [
      `5 of 6 open tasks due or scheduled for tomorrow (${T}), highest priority first:`,
      `1. [highest] paint the fence (tasks/Home.md, due ${T})`,
      `2. [high] order seeds (in progress, tasks/Home.md, scheduled ${T})`,
      `3. [no priority] call the plumber (tasks/Home.md, due ${T})`,
      `4. [low] a (tasks/Home.md, due ${T})`,
      `5. [low] b (tasks/Home.md, due ${T})`,
    ].join("\n"),
  );
});

Deno.test("a task scheduled for tomorrow counts even if its due date has passed, and shows both dates", async () => {
  const vault = await makeVault({
    "tasks/A.md":
      `- [ ] late one 📅 2026-12-01 ⏳ ${T}\n- [ ] overdue 📅 2026-12-01\n- [ ] moved 📅\uFE0F ${T} ⏳ 2026-12-20`,
  });
  const result = await top({ count: 5 }, vault, ENV);
  assertEquals(result.tasks.map((t) => t.text), ["late one", "moved"]);
  const text = await shown(result);
  assert(text.includes(`due 2026-12-01, scheduled ${T}`), text);
  assert(text.includes(`due ${T}, scheduled 2026-12-20`), text);
});

Deno.test("AC2: asked for 10 it answers 10, and 50 are all shown past the engine's 20 lines", async () => {
  const vault = await makeVault({
    "tasks/A.md": Array.from(
      { length: 60 },
      (_, i) => `- [ ] job ${i + 1} 📅 ${T}`,
    ).join("\n"),
  });
  assertEquals((await top({ count: 10 }, vault, ENV)).tasks.length, 10);
  const text = await shown(await top({ count: 50 }, vault, ENV));
  assert(text.includes("\n50. [no priority] job 50 "), text);
  assertEquals(text.includes("job 51"), false);
});

Deno.test("AC2: the count is a whole number from 1 to 50, with no default", () => {
  for (const count of [1, 5, 10, 50]) {
    assert(TopArgsSchema.safeParse({ count }).success, String(count));
  }
  for (const count of [0, 51, -1, 2.5, undefined, "many"]) {
    assertEquals(
      TopArgsSchema.safeParse({ count }).success,
      false,
      String(count),
    );
  }
});

Deno.test("AC3: done, dropped and other marks are never listed, nor a line in a code fence", async () => {
  const vault = await makeVault({
    "tasks/A.md": [
      ...["x", "X", "-", ">", "?", "!"].map((m) => `- [${m}] mark 📅 ${T}`),
      "```",
      `- [ ] fenced 📅 ${T}`,
      "```",
      `  * [ ] nested 📅 ${T}`,
      `1. [/] numbered 📅 ${T}`,
    ].join("\r\n"),
  });
  const result = await top({ count: 50 }, vault, ENV);
  assertEquals(result.tasks.map((t) => t.text), ["numbered", "nested"]);
});

Deno.test("AC3: a code block hides only what is in it, wherever it starts and however it ends", async () => {
  const code = `- [ ] sample 📅 ${T}`;
  const after = `- [ ] after 📅 ${T}`;
  const notes: Record<string, string[]> = {
    "on a bullet": ["- ```js", "  code", "  ```", after],
    "a one-line span": ["```code``` in a sentence", after],
    "longer than the fence inside it": [
      "````md",
      "```",
      code,
      "```",
      code,
      "````",
      after,
    ],
    "tildes round backticks": ["~~~", "```", code, "~~~", after],
    "an info string is no closing fence": ["```", "```js", code, "```", after],
    "in a quote that ends first": ["> ```", `> ${code}`, "", after],
    "a quoted fence inside a block": ["```", "> ```", code, "```", after],
    "on a bullet that ends first": ["- ```", `  ${code}`, after],
    "indented under a bullet": ["- item", "  ```", `  ${code}`, "  ```", after],
    "never closed under a bullet": ["- item", "  ```", "  code", after],
    "never closed under a tabbed bullet": ["-\titem", "\t```", "\tcode", after],
    "never closed under a nested bullet": [
      "- a",
      "  1. b",
      "",
      "     ```",
      `     ${code}`,
      after,
    ],
    "never closed after a quote in a bullet": [
      "- a",
      "  > said",
      "",
      "  ```",
      "  code",
      after,
    ],
    "never closed under a bullet, then a quote": [
      "- item",
      "  ```",
      `> ${after}`,
    ],
    "a checkbox with only a fence": ["- [ ] ```", "  code", "  ```", after],
    "too far in to be a fence": ["text", "    ```", after],
    "too far in to close one": ["```", "    ```", code, "```", after],
  };
  for (const [name, lines] of Object.entries(notes)) {
    const vault = await makeVault({ "tasks/A.md": lines.join("\n") });
    const result = await top({ count: 50 }, vault, ENV);
    assertEquals(result.tasks.map((t) => t.text), ["after"], name);
  }
});

Deno.test("odd long lines, such as a divider of spaced bullets, are read at once", async () => {
  const vault = await makeVault({
    "tasks/A.md": [
      "-   ".repeat(5000),
      `-${" ".repeat(20000)}x`,
      "1.  ".repeat(5000) + "```",
      "> ".repeat(5000),
      "`".repeat(20000) + "x`",
      `${"> ".repeat(5000)}~~~`,
      `${"> ".repeat(5000)}code`,
      `- [ ] after 📅 ${T}`,
    ].join("\n"),
  });
  const started = performance.now();
  const result = await top({ count: 5 }, vault, ENV);
  assert(performance.now() - started < 2000, "took over 2 s");
  assertEquals(result.tasks.map((t) => t.text), ["after"]);
});

Deno.test("AC1: tasks in a quote or a callout are listed too", async () => {
  const vault = await makeVault({
    "tasks/A.md":
      `> [!todo] Plans\n> - [ ] quoted 📅 ${T}\n>> 1. [/] deeper 📅 ${T}\n> - - [ ] two bullets 📅 ${T}\n>- [x] done 📅 ${T}`,
  });
  const result = await top({ count: 5 }, vault, ENV);
  assertEquals(result.tasks.map((t) => [t.text, t.line]), [
    ["deeper", 3],
    ["quoted", 2],
    ["two bullets", 4],
  ]);
});

Deno.test("with two dates or priorities of a kind, the first counts, as in Obsidian Tasks", async () => {
  const vault = await makeVault({
    "tasks/A.md":
      `- [ ] yes 🔺 📅 ${T} ⏬ 📅 2026-12-30\n- [ ] no 📅 2026-12-30 📅 ${T}`,
  });
  const result = await top({ count: 5 }, vault, ENV);
  assertEquals(result.tasks.map((t) => [t.text, t.priority, t.due]), [
    ["yes", "highest", T],
  ]);
});

Deno.test("AC4: with fewer than asked for, it lists them and says how many", async () => {
  const vault = await makeVault({
    "tasks/A.md": `- [ ] one 📅 ${T}\n- [ ] two 📅 ${T}`,
  });
  const two = await shown(await top({ count: 5 }, vault, ENV));
  assertEquals(
    two.split("\n")[0],
    `2 open tasks are due or scheduled for tomorrow (${T}), not 5:`,
  );
  const exact = await shown(await top({ count: 2 }, vault, ENV));
  assertEquals(
    exact.split("\n")[0],
    `2 open tasks are due or scheduled for tomorrow (${T}), highest priority first:`,
  );
  const one = await makeVault({ "tasks/A.md": `- [ ] one 📅 ${T}` });
  assertMatch(
    await shown(await top({ count: 5 }, one, ENV)),
    /^1 open task is due or scheduled for tomorrow \(2026-12-23\), not 5:/,
  );
});

Deno.test("AC5: with everything read and nothing due, the answer is exactly the agreed sentence", async () => {
  const agreed = JSON.parse(await read(SPEC)).specification.recipe.whenEmpty;
  assertEquals(agreed, EMPTY);
  for (
    const files of [
      { "tasks/A.md": "- [ ] no date\n- [x] done 📅 2026-12-23" },
      { "tasks/empty.md": "" },
      {} as Record<string, string>,
    ]
  ) {
    const result = await top({ count: 5 }, await makeVault(files), ENV);
    assertEquals(result.blocks, []);
    assertEquals(await shown(result), agreed);
  }
});

Deno.test("nothing is passed over: daily-named notes, excluded folders and subfolders are read", async () => {
  const vault = await makeVault({
    "tasks/2026-12-22.md": `- [ ] daily 📅 ${T}`,
    "tasks/Templates/T.md": `- [ ] template 📅 ${T}`,
    "tasks/deep/er/D.md": `- [ ] deep 📅 ${T}`,
    "Other/O.md": `- [ ] outside the folder 📅 ${T}`,
    "tasks/.hidden/H.md": `- [ ] hidden 📅 ${T}`,
    "tasks/loud/L.MD": `- [ ] capitals 📅 ${T}`,
    "tasks/notes.txt": `- [ ] text 📅 ${T}`,
  });
  const result = await top(
    { count: 50 },
    { ...vault, excludeFolders: ["tasks/Templates", "Templates"] },
    ENV,
  );
  assertEquals(result.tasks.map((t) => t.text), [
    "daily",
    "template",
    "deep",
    "capitals",
  ]);
  assertEquals(result.files, { read: 4, total: 4, onlyInCloud: 0 });
});

Deno.test("AC6: recurring tasks are counted, not listed, alone or beside others", async () => {
  const vault = await makeVault({
    "tasks/A.md":
      `- [ ] water plants 🔁 every day 📅 ${T}\n- [/] bins 📅 ${T} 🔁 every week\n- [ ] once 📅 ${T}\n- [ ] weekly later 🔁 every week 📅 2026-12-29\n- [x] ran 🔁 every day 📅 ${T}`,
  });
  const result = await top({ count: 5 }, vault, ENV);
  assertEquals(result.tasks.map((t) => t.text), ["once"]);
  assertEquals(result.recurring, 2);
  assertEquals(
    (await shown(result)).split("\n").at(-1),
    "2 recurring tasks due or scheduled for tomorrow are not listed.",
  );
  const only = await makeVault({
    "tasks/A.md": `- [ ] water plants 🔁 every day 📅 ${T}`,
  });
  assertEquals(
    await shown(await top({ count: 5 }, only, ENV)),
    "1 recurring task due or scheduled for tomorrow is not listed.\nNo other tasks are due or scheduled for tomorrow.",
  );
});

Deno.test("AC7: some files unreadable, with tasks found, none found, and only recurring ones", async () => {
  const unread = "1 of 3 files could not be read, so tasks may be missing.";
  const found = await makeVault({
    "tasks/A.md": `- [ ] one 📅 ${T}`,
    "tasks/B.md": "",
    "tasks/bad.md": `- [ ] unseen 📅 ${T}`,
  });
  const result = await top({ count: 5 }, found, failing("bad.md"));
  assertEquals(result.files, { read: 2, total: 3, onlyInCloud: 0 });
  assertEquals((await shown(result)).split("\n").at(-1), unread);

  const none = await makeVault({
    "tasks/A.md": "",
    "tasks/B.md": "",
    "tasks/bad.md": "",
  });
  assertEquals(
    await shown(await top({ count: 5 }, none, failing("bad.md"))),
    "No tasks due or scheduled for tomorrow were found in the 2 of 3 files that could be read.",
  );

  const recurring = await makeVault({
    "tasks/A.md": `- [ ] water 🔁 every day 📅 ${T}`,
    "tasks/B.md": "",
    "tasks/bad.md": "",
  });
  assertEquals(
    await shown(await top({ count: 5 }, recurring, failing("bad.md"))),
    "1 recurring task due or scheduled for tomorrow is not listed.\nNo other tasks due or scheduled for tomorrow were found in the 2 of 3 files that could be read.",
  );
});

Deno.test("AC7: when no file can be read, it says so and never that nothing is due", async () => {
  const vault = await makeVault({ "tasks/A.md": "x", "tasks/B.md": "x" });
  const text = await shown(await top({ count: 5 }, vault, failing(".md")));
  assertEquals(
    text,
    "None of the 2 files could be read, so tomorrow's tasks are not known.",
  );
  const one = await makeVault({ "tasks/A.md": "x" });
  assertEquals(
    await shown(await top({ count: 5 }, one, failing(".md"))),
    "The only file could not be read, so tomorrow's tasks are not known.",
  );
});

Deno.test("AC7: folders that can't be opened are counted apart from files", async () => {
  const vault = await makeVault({
    "tasks/A.md": "",
    "tasks/shut/S.md": `- [ ] unseen 📅 ${T}`,
  });
  const result = await top({ count: 5 }, vault, failing("/shut"));
  assertEquals(result.files, { read: 1, total: 1, onlyInCloud: 0 });
  assertEquals(result.foldersNotOpened, 1);
  const line = "1 folder could not be opened, so tasks may be missing.";
  const none =
    "No tasks due or scheduled for tomorrow were found in the files that could be read.";
  assertEquals(await shown(result), `${none}\n${line}`);

  const noFiles = await makeVault({ "tasks/shut/S.md": "" });
  assertEquals(
    await shown(await top({ count: 5 }, noFiles, failing("/shut"))),
    `${none}\n${line}`,
  );
});

Deno.test("AC7: when the tasks folder can't be opened, it says so", async () => {
  const vault = await makeVault({ "tasks/A.md": `- [ ] one 📅 ${T}` });
  for (const shut of ["/tasks", "/vault itself"]) {
    assertEquals(
      await shown(await top({ count: 5 }, vault, failing(shut))),
      "The tasks folder could not be opened, so tomorrow's tasks are not known.",
      shut,
    );
  }
});

Deno.test("AC7: a file only in iCloud is counted and never opened", async () => {
  const vault = await makeVault({
    "tasks/A.md": `- [ ] here 📅 ${T}`,
    "tasks/cloud.md": "stands for a file that is only in iCloud",
  });
  const opened: string[] = [];
  const env: TopEnv = {
    ...ENV,
    files: {
      ...localFiles,
      stat: async (path) => ({
        ...await localFiles.stat(path),
        ...(path.endsWith("cloud.md") ? { size: 40, blocks: 0 } : {}),
      }),
      read: async (path) => {
        opened.push(path.split("/").pop()!);
        return await localFiles.read(path);
      },
      onlyInCloud: (info) => onlyInCloud(info, "darwin"),
    },
  };
  const result = await top({ count: 5 }, vault, env);
  assertEquals(opened, ["A.md"]);
  assertEquals(result.files, { read: 1, total: 2, onlyInCloud: 1 });
  assertEquals(
    (await shown(result)).split("\n").at(-1),
    "1 of 2 files could not be read, so tasks may be missing. 1 is only in iCloud.",
  );
});

Deno.test("the iCloud rule: a size with no blocks, on macOS only", () => {
  assertEquals(onlyInCloud({ size: 40, blocks: 0 }, "darwin"), true);
  assertEquals(onlyInCloud({ size: 40, blocks: 8 }, "darwin"), false);
  assertEquals(onlyInCloud({ size: 0, blocks: 0 }, "darwin"), false);
  assertEquals(onlyInCloud({ size: 40, blocks: null }, "darwin"), false);
  assertEquals(onlyInCloud({ size: 40, blocks: 0 }, "linux"), false);
});

Deno.test("the hidden stub an older macOS leaves for an iCloud note counts as not read", async () => {
  const vault = await makeVault({
    "tasks/A.md": "",
    "tasks/.B.md.icloud": "stub",
    "tasks/.photo.png.icloud": "stub",
  });
  const result = await top({ count: 5 }, vault, ENV);
  assertEquals(result.files, { read: 1, total: 2, onlyInCloud: 1 });
  assertEquals(
    await shown(result),
    "No tasks due or scheduled for tomorrow were found in the 1 of 2 files that could be read. 1 is only in iCloud.",
  );
});

Deno.test("links are not followed: a note counts as not read, a folder as not opened, an image as nothing", async () => {
  const outside = await makeVault({ "tasks/x.md": `- [ ] out 📅 ${T}` });
  const image = await makeVault({ "tasks/A.md": "", "pic.png": "x" });
  await Deno.symlink(
    `${image.vaultPath}/pic.png`,
    `${image.vaultPath}/tasks/pic.png`,
  );
  await Deno.symlink("nowhere", `${image.vaultPath}/tasks/broken.png`);
  assertEquals(await shown(await top({ count: 5 }, image, ENV)), EMPTY);

  await Deno.symlink(
    `${outside.vaultPath}/tasks/x.md`,
    `${image.vaultPath}/tasks/x.md`,
  );
  await Deno.symlink("nowhere", `${image.vaultPath}/tasks/broken.md`);
  await Deno.symlink(
    `${outside.vaultPath}/tasks`,
    `${image.vaultPath}/tasks/linked`,
  );
  const result = await top({ count: 5 }, image, ENV);
  assertEquals(result.tasks, []);
  assertEquals(result.files, { read: 1, total: 3, onlyInCloud: 0 });
  assertEquals(result.foldersNotOpened, 1);
  assertEquals((await shown(result)).includes("iCloud"), false);
});

Deno.test("tomorrow follows the calendar: month and year end, leap day and clock changes", () => {
  const cases: Array<[string, string, string]> = [
    ["2026-01-31T12:00:00Z", "Europe/London", "2026-02-01"],
    ["2026-12-31T12:00:00Z", "Europe/London", "2027-01-01"],
    ["2028-02-28T12:00:00Z", "Europe/London", "2028-02-29"],
    ["2028-02-29T12:00:00Z", "Europe/London", "2028-03-01"],
    // 25 October 2026 has 25 hours in London: 24 later is still the 25th.
    ["2026-10-24T23:30:00Z", "Europe/London", "2026-10-26"],
    // 28 March 2026, 23:30: 24 hours later is already the 30th.
    ["2026-03-28T23:30:00Z", "Europe/London", "2026-03-29"],
    // The zone decides the day.
    ["2026-12-22T20:00:00Z", "Asia/Tokyo", "2026-12-24"],
    ["2026-12-22T02:00:00Z", "America/New_York", "2026-12-22"],
  ];
  for (const [now, zone, expected] of cases) {
    assertEquals(tomorrowIn(new Date(now), zone), expected, `${now} ${zone}`);
  }
});

Deno.test("tasksFolder: tasks by default, a subfolder if set, never outside the vault", async () => {
  const vault = await makeVault({
    "tasks/A.md": `- [ ] default 📅 ${T}`,
    "Work/To do/B.md": `- [ ] other 📅 ${T}`,
  });
  const texts = async (tasksFolder?: string) =>
    (await top(
      { count: 5 },
      tasksFolder === undefined ? vault : { ...vault, tasksFolder },
      ENV,
    )).tasks.map((t) => t.text);
  assertEquals(await texts(), ["default"]);
  assertEquals(await texts("Work/To do/"), ["other"]);
  await Deno.symlink(`${vault.vaultPath}/Work`, `${vault.vaultPath}/linked`);
  for (const bad of ["/tasks", "../tasks", "Work/../..", "linked/To do"]) {
    await assertRejects(() => texts(bad), Error, "inside the vault");
  }
  await assertRejects(() => texts("missing"), Error, "tasksFolder");
  await assertRejects(() => texts("tasks/A.md"), Error, "tasksFolder");
});

Deno.test("AC8: settings from before this version still parse, and the version has its upgrade", async () => {
  const old = {
    vaultPath: "/v",
    excludeFolders: ["Templates"],
    batchSize: 150,
    logAs: "you@example.com",
    captureModel: "capture",
    captureUrl: "http://127.0.0.1:3002",
    matchThreshold: 0.5,
  };
  assertEquals(GlobalArgsSchema.parse(old), { ...old, tasksFolder: "tasks" });
  const manifest = parseYaml(await read("../../manifest.yaml")) as {
    version: string;
    workflows: string[];
    labels: string[];
  };
  assertEquals(model.version, manifest.version);
  const upgrade = model.upgrades.at(-1)!;
  assertEquals(upgrade.toVersion, manifest.version);
  assertEquals(upgrade.upgradeAttributes(old), old);
  assertEquals(manifest.workflows, [
    "workflow-obsidian-task-scan.yaml",
    "workflow-obsidian-task-scan-candidates.yaml",
    "workflow-obsidian-task-scan-top.yaml",
  ]);
  assertEquals(manifest.labels.includes("effects-read"), false);
});

Deno.test("the method stores one result and logs counts only", async () => {
  const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const tomorrow = tomorrowIn(new Date(), zone);
  const vault = await makeVault({
    "tasks/Secret plans.md": `- [ ] buy the lighthouse 📅 ${tomorrow}`,
  });
  const writes: Array<{ spec: string; name: string; data: unknown }> = [];
  const logs: string[] = [];
  const result = await model.methods.top.execute({ count: 5 }, {
    globalArgs: vault,
    logger: { info: (m, p) => logs.push(m + JSON.stringify(p ?? {})) },
    writeResource: (spec, name, data) => {
      writes.push({ spec, name, data });
      return Promise.resolve({ name });
    },
  });
  assertEquals(result.dataHandles, [{ name: "top" }]);
  assertEquals(writes.map((w) => [w.spec, w.name]), [["top", "top"]]);
  const stored = TopSchema.parse(writes[0].data);
  assertEquals(stored.date, tomorrow);
  assertEquals(stored.asked, 5);
  assertEquals(stored.tasks.length, 1);
  assert("top" in model.resources);
  assert(logs.length > 0);
  for (const word of ["lighthouse", "Secret", vault.vaultPath]) {
    assertEquals(logs.join("\n").includes(word), false, word);
  }
});

Deno.test("the recipe's pattern takes the agreed phrases with a count from 1 to 50, and nothing else", async () => {
  const { examples } = JSON.parse(await read(SPEC)).specification.recipe;
  const recipe = JSON.parse((await recipeWorkflow()).tags.puddlerouterRecipe);
  const engine = new RegExp(`^(?:${recipe.pattern})$`, "i");
  assertEquals(
    examples.map((e: { phrase: string }) => engine.exec(e.phrase)?.[1]),
    ["5", "10"],
  );
  for (
    const phrase of [
      "Show me tomorrow's top 5 tasks?",
      "show me tomorrow’s top 50 tasks.",
      "show me tomorrows top 1 task",
    ]
  ) assert(engine.test(phrase), phrase);
  for (
    const phrase of [
      "show me tomorrows top 0 tasks",
      "show me tomorrows top 51 tasks",
      "show me tomorrows top 05 tasks",
      "show me tomorrows top tasks",
      "show me todays top 5 tasks",
      "show me tomorrows top 5 tasks and do them",
      "which tasks in my vault could a swamp extension do",
    ]
  ) assertEquals(engine.test(phrase), false, phrase);
  const other = JSON.parse(
    (parseYaml(
      await read("../../workflows/workflow-obsidian-task-scan-candidates.yaml"),
    ) as RecipeWorkflow).tags.puddlerouterRecipe,
  );
  const otherEngine = new RegExp(`^(?:${other.pattern})$`, "i");
  for (const { phrase } of examples) {
    assertEquals(otherEngine.test(phrase), false, phrase);
  }
  assert(other.id !== recipe.id);
});

Deno.test("the recipe calls top once with the count, names its request and keeps the agreed empty text", async () => {
  const spec = JSON.parse(await read(SPEC));
  const wf = await recipeWorkflow();
  const recipe = JSON.parse(wf.tags.puddlerouterRecipe);
  assertEquals(recipe.extension, model.type);
  assertEquals(recipe.dataName, "top");
  assertEquals(recipe.inputs, { count: { capture: 1, as: "int" } });
  assertEquals(recipe.empty, spec.specification.recipe.whenEmpty);
  assertEquals(recipe.source, { url: spec.request.url, version: 2 });
  assertEquals(wf.inputs.properties.count.type, "integer");
  assertEquals(wf.inputs.required, ["count"]);
  const steps = wf.jobs.flatMap((j) => j.steps);
  assertEquals(steps.map((s) => s.task), [{
    type: "model_method",
    modelIdOrName: "obsidian-task-scan-model",
    methodName: "top",
    inputs: { count: "${{ inputs.count }}" },
  }]);
});
