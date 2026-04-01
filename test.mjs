/**
 * Integration test: runs the worker with miniflare and exercises
 * real DO transactionSync via HTTP endpoints.
 *
 * Usage: npm run test
 * (builds the worker first, then runs this script)
 */
import { Miniflare } from "miniflare"
import { readFileSync } from "fs"

const workerScript = readFileSync("dist/worker.js", "utf-8")

const mf = new Miniflare({
  modules: true,
  script: workerScript,
  durableObjects: {
    TEST_DO: { className: "TestDO", useSQLite: true }
  }
})

const BASE = "http://localhost"

async function request(path) {
  const res = await mf.dispatchFetch(`${BASE}${path}`)
  if (!res.ok) {
    const text = await res.text()
    throw new Error(`${path} failed (${res.status}): ${text}`)
  }
  return res.json()
}

let passed = 0
let failed = 0

async function test(name, path, check, { skipSetup = false } = {}) {
  try {
    await request("/reset")
    if (!skipSetup) await request("/setup")
    const result = await request(path)
    check(result)
    console.log(`  ✓ ${name}`)
    passed++
  } catch (e) {
    console.log(`  ✗ ${name}`)
    console.log(`    ${e.message}`)
    failed++
  }
}

function assert(condition, msg) {
  if (!condition) throw new Error(`Assertion failed: ${msg}`)
}

function assertDeepEqual(actual, expected, msg) {
  const a = JSON.stringify(actual)
  const e = JSON.stringify(expected)
  if (a !== e) throw new Error(`${msg}\n    expected: ${e}\n    actual:   ${a}`)
}

console.log("\nDO Transaction Integration Tests\n")

await test("commit persists data", "/test-commit", (r) => {
  assertDeepEqual(r.rows, [{ name: "alice" }, { name: "bob" }], "commit rows")
})

await test("rollback discards writes on failure", "/test-rollback", (r) => {
  assertDeepEqual(r.rows, [{ name: "pre-existing" }], "rollback rows")
})

await test("read own writes within transaction", "/test-read-own-writes", (r) => {
  assertDeepEqual(r.midRows, [{ name: "alice" }], "mid-transaction rows")
  assertDeepEqual(r.finalRows, [{ name: "alice" }, { name: "bob" }], "final rows")
})

await test("nested transactions commit", "/test-nested", (r) => {
  assertDeepEqual(r.rows, [{ name: "outer" }, { name: "inner" }], "nested rows")
})

await test("nested failure rolls back everything", "/test-nested-rollback", (r) => {
  assertDeepEqual(r.rows, [], "nested rollback rows")
})

await test("migrator runs migrations in a transaction", "/test-migrator", (r) => {
  // Migrations were applied
  assert(r.completed.length === 2, `expected 2 migrations, got ${r.completed.length}`)
  assertDeepEqual(r.completed, [
    { id: 1, name: "create_users" },
    { id: 2, name: "create_posts" }
  ], "completed migrations")

  // Tables are functional
  assertDeepEqual(r.users, [{ id: 1, name: "alice" }], "users after migration")
  assertDeepEqual(r.posts, [{ id: 1, user_id: 1, title: "hello world" }], "posts after migration")

  // Migration tracking table is populated
  assert(r.migrations.length === 2, `expected 2 migration records, got ${r.migrations.length}`)
}, { skipSetup: true })

await test("schema model + sql.insert/update + makeRepository", "/test-model", (r) => {
  // sql.insert + sql.update
  assertDeepEqual(r.usersAfterUpdate, [
    { id: 1, name: "alice-updated", age: 31 },
    { id: 2, name: "bob", age: 25 }
  ], "users after update")

  // sql.insert with multiple rows
  assertDeepEqual(r.posts, [
    { id: 1, user_id: 1, title: "first post" },
    { id: 2, user_id: 2, title: "hello world" },
    { id: 3, user_id: 1, title: "second post" }
  ], "posts after batch insert")

  // makeRepository: insert returns typed model
  assertDeepEqual(r.charlie, { id: 3, name: "charlie", age: 20 }, "repo.insert")

  // makeRepository: update returns typed model
  assertDeepEqual(r.charlieUpdated, { id: 3, name: "charlie", age: 21 }, "repo.update")

  // makeRepository: findById
  assertDeepEqual(r.found, { id: 3, name: "charlie", age: 21 }, "repo.findById")

  // all data after transaction with repo + raw sql
  assert(r.allUsers.length === 4, `expected 4 users, got ${r.allUsers.length}`)
  assert(r.allPosts.length === 4, `expected 4 posts, got ${r.allPosts.length}`)
}, { skipSetup: true })

console.log(`\n${passed} passed, ${failed} failed\n`)

await mf.dispose()
process.exit(failed > 0 ? 1 : 0)
