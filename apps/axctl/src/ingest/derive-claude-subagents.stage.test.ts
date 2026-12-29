import { BunFileSystem, BunPath } from "@effect/platform-bun";
import { describe, expect, it } from "bun:test";
import { Effect, Layer, Schema } from "effect";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
    __testDiscoverClaudeSubagents,
    SubagentsKey,
    subagentsStage,
} from "./derive-claude-subagents.ts";

const BunFsLayer = Layer.merge(BunFileSystem.layer, BunPath.layer);

const discover = (root: string) =>
    Effect.runPromise(__testDiscoverClaudeSubagents(root).pipe(Effect.provide(BunFsLayer)));

describe("subagentsStage", () => {
    it("declares the canonical key/deps/tags", () => {
        expect(Schema.decodeUnknownSync(SubagentsKey)("subagents")).toBe("subagents");
        expect(subagentsStage.meta.key).toBe("subagents");
        expect(subagentsStage.meta.deps).toEqual(["claude", "codex"]);
        expect(subagentsStage.meta.tags).toEqual(["derive"]);
    });

    it("accepts a missing optional transcript root", async () => {
        const base = await mkdtemp(join(tmpdir(), "ax-subagent-missing-root-"));
        expect(await discover(join(base, "missing"))).toEqual([]);
    });

    it("reports a regular file transcript root", async () => {
        const base = await mkdtemp(join(tmpdir(), "ax-subagent-file-root-"));
        const root = join(base, "not-a-directory");
        await writeFile(root, "data");

        const error = await Effect.runPromise(
            Effect.flip(__testDiscoverClaudeSubagents(root).pipe(Effect.provide(BunFsLayer))),
        );
        expect(error.reason._tag).not.toBe("NotFound");
    });

    const agentLine = (agent: string, parent: string, timestamp: string) =>
        JSON.stringify({ type: "user", agentId: agent, sessionId: parent, timestamp });

    it("skips a regular file inside a project dir", async () => {
        // Claude Code writes `sessions-index.json` next to the session dirs.
        const root = await mkdtemp(join(tmpdir(), "ax-subagent-stray-file-"));
        const subagents = join(root, "project-a", "parent", "subagents");
        await mkdir(subagents, { recursive: true });
        await writeFile(join(root, "project-a", "sessions-index.json"), "{}");
        await writeFile(join(root, "project-a", "parent.jsonl"), "");
        await writeFile(
            join(subagents, "agent-a1.jsonl"),
            `${agentLine("a1", "parent", "2026-06-17T10:00:00.000Z")}\n`,
        );

        const found = await discover(root);
        expect(found.map((m) => m.agentId)).toEqual(["a1"]);
    });

    it("finds Workflow agents under subagents/workflows/<run>/", async () => {
        const root = await mkdtemp(join(tmpdir(), "ax-subagent-workflow-"));
        const subagents = join(root, "project-a", "parent", "subagents");
        const run = join(subagents, "workflows", "wf_1");
        await mkdir(run, { recursive: true });
        await writeFile(
            join(subagents, "agent-direct.jsonl"),
            `${agentLine("direct", "parent", "2026-06-17T10:00:00.000Z")}\n`,
        );
        await writeFile(
            join(run, "agent-wf.jsonl"),
            `${agentLine("wf", "parent", "2026-06-17T10:00:00.000Z")}\n`,
        );
        await writeFile(join(run, "agent-wf.meta.json"), "{}");
        // The run's journal is not an agent transcript.
        await writeFile(join(run, "journal.jsonl"), `${JSON.stringify({ type: "started" })}\n`);

        const found = await discover(root);
        expect(found.map((m) => m.agentId).sort()).toEqual(["direct", "wf"]);
        expect(found.find((m) => m.agentId === "wf")?.file).toBe(join(run, "agent-wf.jsonl"));
    });

    it("reads the parent of a fork agent from its fork-context-ref line", async () => {
        const root = await mkdtemp(join(tmpdir(), "ax-subagent-fork-"));
        const subagents = join(root, "project-a", "parent", "subagents");
        await mkdir(subagents, { recursive: true });
        const ref = JSON.stringify({
            type: "fork-context-ref",
            agentId: "f1",
            parentSessionId: "parent",
            parentLastUuid: "uuid-1",
            contextLength: 224,
        });
        await writeFile(
            join(subagents, "agent-f1.jsonl"),
            `${ref}\n${agentLine("f1", "parent", "2026-06-17T10:00:00.000Z")}\n` +
                `${agentLine("f1", "parent", "2026-06-17T10:05:00.000Z")}\n`,
        );

        expect(await discover(root)).toMatchObject([{
            agentId: "f1",
            parentSessionId: "parent",
            subagentSessionId: "claude-subagent-f1",
            startedAt: "2026-06-17T10:00:00.000Z",
            endedAt: "2026-06-17T10:05:00.000Z",
        }]);
    });
});
