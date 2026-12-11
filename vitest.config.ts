import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["test/**/*.test.ts", "test/**/*.test.tsx"],
    globalSetup: ["test/global-setup.ts"],
    // Test files share one database and truncate it between tests.
    fileParallelism: false,
    passWithNoTests: true,
  },
});
