import { randomBytes } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { generateBackend } from "../src/generation/backend.js";
import { resolvedFixture } from "./fixtures.js";
import { generatedRuntime } from "./generated-runtime.js";

describe("generated stateless HTTP database client reuse", () => {
  it("reuses schema/client setup, separates credentials and invalidates on proxy changes", () => {
    const files = generateBackend(resolvedFixture(), "core-api").virtualFileSystem.snapshot();
    const file = "apps/api-core/src/platform/database/drizzle-database.ts";
    const neon = vi.fn((connection: string) => ({ connection }));
    const drizzle = vi.fn((client: unknown) => ({ client, execute: vi.fn() }));
    const env: Record<string, string | undefined> = {};
    const load = generatedRuntime(
      {
        [file]: files[file],
        "apps/api-core/src/platform/database/schema/index.ts": "export {};",
      },
      {
        "@neondatabase/serverless": { neon, neonConfig: {} },
        "drizzle-orm/neon-http": { drizzle },
      },
      { process: { env } },
    );
    const create = load(file).createDrizzleDatabase as (connection: string) => {
      client: unknown;
      execute: ReturnType<typeof vi.fn>;
    };
    const firstUrl = new URL("postgres://db.example/one");
    firstUrl.username = "test-user";
    firstUrl.password = randomBytes(24).toString("hex");
    const firstConnection = firstUrl.toString();
    const first = create(firstConnection);
    expect(create(firstConnection)).toBe(first);
    expect(drizzle).toHaveBeenCalledTimes(1);
    // Queries are still executed each time; no row/session/permission cache is introduced.
    first.execute("query-1");
    first.execute("query-2");
    expect(first.execute).toHaveBeenCalledTimes(2);
    const rotatedUrl = new URL(firstConnection);
    rotatedUrl.password = randomBytes(24).toString("hex");
    const rotatedConnection = rotatedUrl.toString();
    const rotated = create(rotatedConnection);
    expect(rotated).not.toBe(first);
    const otherUrl = new URL(rotatedConnection);
    otherUrl.pathname = "/two";
    const otherConnection = otherUrl.toString();
    const other = create(otherConnection);
    expect(other).not.toBe(rotated);
    env.NEON_HTTP_PROXY_URL = "http://127.0.0.1:4444/sql";
    const proxied = create(otherConnection);
    expect(proxied).not.toBe(other);
    expect(create(otherConnection)).toBe(proxied);
    expect(drizzle).toHaveBeenCalledTimes(4);
    const proxyUrl = new URL("http://127.0.0.1/sql");
    proxyUrl.username = randomBytes(12).toString("hex");
    proxyUrl.password = randomBytes(24).toString("hex");
    env.NEON_HTTP_PROXY_URL = proxyUrl.toString();
    expect(() => create(otherConnection)).toThrow("without credentials");
  });
});
