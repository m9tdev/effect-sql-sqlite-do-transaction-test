import { SqliteClient } from "@effect/sql-sqlite-do";
import * as SqliteMigrator from "@effect/sql-sqlite-do/SqliteMigrator";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as ServiceMap from "effect/ServiceMap";
import { Model } from "effect/unstable/schema";
import * as Reactivity from "effect/unstable/reactivity/Reactivity";
import * as SqlClient from "effect/unstable/sql/SqlClient";
import * as SqlModel from "effect/unstable/sql/SqlModel";

// --- Schema models ---

class User extends Model.Class<User>("User")({
  id: Model.Generated(Schema.Int),
  name: Schema.String,
  age: Schema.Int,
}) {}

class Post extends Model.Class<Post>("Post")({
  id: Model.Generated(Schema.Int),
  userId: Schema.Int,
  title: Schema.String,
}) {}

interface Env {
  TEST_DO: DurableObjectNamespace;
}

export class TestDO {
  ctx: DurableObjectState;
  env: Env;

  constructor(ctx: DurableObjectState, env: Env) {
    this.ctx = ctx;
    this.env = env;
  }

  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);
    const path = url.pathname;

    try {
      if (path === "/setup") {
        return await this.setup();
      } else if (path === "/test-commit") {
        return await this.testCommit();
      } else if (path === "/test-rollback") {
        return await this.testRollback();
      } else if (path === "/test-read-own-writes") {
        return await this.testReadOwnWrites();
      } else if (path === "/test-nested") {
        return await this.testNested();
      } else if (path === "/test-nested-rollback") {
        return await this.testNestedRollback();
      } else if (path === "/test-migrator") {
        return await this.testMigrator();
      } else if (path === "/test-model") {
        return await this.testModel();
      } else if (path === "/reset") {
        return await this.reset();
      } else {
        return new Response("Not found", { status: 404 });
      }
    } catch (e: any) {
      return new Response(
        JSON.stringify({ error: e.message, stack: e.stack }),
        {
          status: 500,
          headers: { "content-type": "application/json" },
        },
      );
    }
  }

  private async reset(): Promise<Response> {
    const result = await Effect.runPromise(
      Effect.gen(
        function* (this: TestDO) {
          const sql = yield* SqliteClient.make({
            db: this.ctx.storage.sql,
            storage: this.ctx.storage,
          });
          yield* sql`DROP TABLE IF EXISTS posts`;
          yield* sql`DROP TABLE IF EXISTS users`;
          yield* sql`DROP TABLE IF EXISTS effect_sql_migrations`;
          return { ok: true };
        }.bind(this),
      ).pipe(Effect.scoped, Effect.provide(Reactivity.layer)),
    );
    return Response.json(result);
  }

  private async setup(): Promise<Response> {
    const result = await Effect.runPromise(
      Effect.gen(
        function* (this: TestDO) {
          const sql = yield* SqliteClient.make({
            db: this.ctx.storage.sql,
            storage: this.ctx.storage,
          });
          yield* sql`CREATE TABLE IF NOT EXISTS users (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL)`;
          return { ok: true };
        }.bind(this),
      ).pipe(Effect.scoped, Effect.provide(Reactivity.layer)),
    );
    return Response.json(result);
  }

  private async testCommit(): Promise<Response> {
    const result = await Effect.runPromise(
      Effect.gen(
        function* (this: TestDO) {
          const sql = yield* SqliteClient.make({
            db: this.ctx.storage.sql,
            storage: this.ctx.storage,
          });
          yield* sql`DELETE FROM users`;

          // Transaction that should commit
          yield* Effect.gen(function* () {
            yield* sql`INSERT INTO users (name) VALUES (${"alice"})`;
            yield* sql`INSERT INTO users (name) VALUES (${"bob"})`;
          }).pipe(sql.withTransaction);

          const rows = yield* sql`SELECT name FROM users ORDER BY id`;
          return { rows };
        }.bind(this),
      ).pipe(Effect.scoped, Effect.provide(Reactivity.layer)),
    );
    return Response.json(result);
  }

  private async testRollback(): Promise<Response> {
    const result = await Effect.runPromise(
      Effect.gen(
        function* (this: TestDO) {
          const sql = yield* SqliteClient.make({
            db: this.ctx.storage.sql,
            storage: this.ctx.storage,
          });
          yield* sql`DELETE FROM users`;
          yield* sql`INSERT INTO users (name) VALUES (${"pre-existing"})`;

          // Transaction that should roll back
          yield* Effect.gen(function* () {
            yield* sql`INSERT INTO users (name) VALUES (${"alice"})`;
            yield* sql`INSERT INTO users (name) VALUES (${"bob"})`;
            return yield* Effect.fail("simulated failure");
          }).pipe(sql.withTransaction, Effect.ignore);

          const rows = yield* sql`SELECT name FROM users ORDER BY id`;
          return { rows };
        }.bind(this),
      ).pipe(Effect.scoped, Effect.provide(Reactivity.layer)),
    );
    return Response.json(result);
  }

  private async testReadOwnWrites(): Promise<Response> {
    const result = await Effect.runPromise(
      Effect.gen(
        function* (this: TestDO) {
          const sql = yield* SqliteClient.make({
            db: this.ctx.storage.sql,
            storage: this.ctx.storage,
          });
          yield* sql`DELETE FROM users`;

          let midRows: any[] = [];
          yield* Effect.gen(function* () {
            yield* sql`INSERT INTO users (name) VALUES (${"alice"})`;
            midRows = yield* sql`SELECT name FROM users ORDER BY id`;
            yield* sql`INSERT INTO users (name) VALUES (${"bob"})`;
          }).pipe(sql.withTransaction);

          const finalRows = yield* sql`SELECT name FROM users ORDER BY id`;
          return { midRows, finalRows };
        }.bind(this),
      ).pipe(Effect.scoped, Effect.provide(Reactivity.layer)),
    );
    return Response.json(result);
  }

  private async testNested(): Promise<Response> {
    const result = await Effect.runPromise(
      Effect.gen(
        function* (this: TestDO) {
          const sql = yield* SqliteClient.make({
            db: this.ctx.storage.sql,
            storage: this.ctx.storage,
          });
          yield* sql`DELETE FROM users`;

          yield* Effect.gen(function* () {
            yield* sql`INSERT INTO users (name) VALUES (${"outer"})`;
            yield* Effect.gen(function* () {
              yield* sql`INSERT INTO users (name) VALUES (${"inner"})`;
            }).pipe(sql.withTransaction);
          }).pipe(sql.withTransaction);

          const rows = yield* sql`SELECT name FROM users ORDER BY id`;
          return { rows };
        }.bind(this),
      ).pipe(Effect.scoped, Effect.provide(Reactivity.layer)),
    );
    return Response.json(result);
  }

  private async testMigrator(): Promise<Response> {
    const ctx = this.ctx;
    const result = await Effect.runPromise(
      Effect.gen(function* () {
        const sql = yield* SqliteClient.make({
          db: ctx.storage.sql,
          storage: ctx.storage,
        });

        // Run migrations using fromRecord loader
        const completed = yield* SqliteMigrator.run({
          loader: SqliteMigrator.fromRecord({
            "0001_create_users": Effect.gen(function* () {
              const sql = yield* SqlClient.SqlClient;
              yield* sql`CREATE TABLE users (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL)`;
            }),
            "0002_create_posts": Effect.gen(function* () {
              const sql = yield* SqlClient.SqlClient;
              yield* sql`CREATE TABLE posts (id INTEGER PRIMARY KEY AUTOINCREMENT, user_id INTEGER NOT NULL, title TEXT NOT NULL, FOREIGN KEY (user_id) REFERENCES users(id))`;
            }),
          }),
        }).pipe(
          Effect.provideServices(
            ServiceMap.make(SqliteClient.SqliteClient, sql).pipe(
              ServiceMap.add(SqlClient.SqlClient, sql),
            ),
          ),
        );

        // Verify tables exist by inserting and querying
        yield* sql`INSERT INTO users (name) VALUES (${"alice"})`;
        yield* sql`INSERT INTO posts (user_id, title) VALUES (${1}, ${"hello world"})`;
        const users = yield* sql`SELECT * FROM users`;
        const posts = yield* sql`SELECT * FROM posts`;

        // Check migrations table
        const migrations =
          yield* sql`SELECT migration_id, name FROM effect_sql_migrations ORDER BY migration_id`;

        return {
          completed: completed.map(([id, name]) => ({ id, name })),
          users,
          posts,
          migrations,
        };
      }).pipe(Effect.scoped, Effect.provide(Reactivity.layer)),
    );
    return Response.json(result);
  }

  private async testModel(): Promise<Response> {
    const ctx = this.ctx;
    const result = await Effect.runPromise(
      Effect.gen(function* () {
        const sql = yield* SqliteClient.make({
          db: ctx.storage.sql,
          storage: ctx.storage,
        });

        const provideClient = Effect.provideServices(
          ServiceMap.make(SqliteClient.SqliteClient, sql).pipe(
            ServiceMap.add(SqlClient.SqlClient, sql),
          ),
        );

        // Migration: create tables
        yield* SqliteMigrator.run({
          loader: SqliteMigrator.fromRecord({
            "0001_create_users": Effect.gen(function* () {
              const sql = yield* SqlClient.SqlClient;
              yield* sql`CREATE TABLE users (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, age INTEGER NOT NULL)`;
            }),
            "0002_create_posts": Effect.gen(function* () {
              const sql = yield* SqlClient.SqlClient;
              yield* sql`CREATE TABLE posts (id INTEGER PRIMARY KEY AUTOINCREMENT, user_id INTEGER NOT NULL, title TEXT NOT NULL, FOREIGN KEY (user_id) REFERENCES users(id))`;
            }),
          }),
        }).pipe(provideClient);

        // --- sql.insert helper ---
        yield* sql`INSERT INTO users ${sql.insert({ name: "alice", age: 30 })}`;
        yield* sql`INSERT INTO users ${sql.insert({ name: "bob", age: 25 })}`;

        // --- sql.update helper ---
        yield* sql`UPDATE users SET ${sql.update({ name: "alice-updated", age: 31 })} WHERE id = ${1}`;

        const usersAfterUpdate = yield* sql`SELECT * FROM users ORDER BY id`;

        // --- sql.insert with multiple rows ---
        yield* sql`INSERT INTO posts ${sql.insert([
          { user_id: 1, title: "first post" },
          { user_id: 2, title: "hello world" },
          { user_id: 1, title: "second post" },
        ])}`;

        const posts = yield* sql`SELECT * FROM posts ORDER BY id`;

        // --- makeRepository with Model ---
        const userRepo = yield* SqlModel.makeRepository(User, {
          tableName: "users",
          idColumn: "id",
          spanPrefix: "User",
        }).pipe(provideClient);

        // repo.insert returns typed result
        const charlie = yield* userRepo.insert(
          User.insert.makeUnsafe({ name: "charlie", age: 20 }),
        );

        // repo.update
        const charlieUpdated = yield* userRepo.update(
          User.update.makeUnsafe({ ...charlie, age: 21 }),
        );

        // repo.findById
        const found = yield* userRepo.findById(charlieUpdated.id);

        // Everything inside a transaction
        yield* Effect.gen(function* () {
          yield* userRepo.insert(
            User.insert.makeUnsafe({ name: "dave", age: 40 }),
          );
          yield* sql`INSERT INTO posts ${sql.insert({ user_id: charlie.id, title: "charlie's post" })}`;
        }).pipe(sql.withTransaction);

        const allUsers = yield* sql`SELECT * FROM users ORDER BY id`;
        const allPosts = yield* sql`SELECT * FROM posts ORDER BY id`;

        return {
          usersAfterUpdate,
          posts,
          charlie: { id: charlie.id, name: charlie.name, age: charlie.age },
          charlieUpdated: {
            id: charlieUpdated.id,
            name: charlieUpdated.name,
            age: charlieUpdated.age,
          },
          found: { id: found.id, name: found.name, age: found.age },
          allUsers,
          allPosts,
        };
      }).pipe(Effect.scoped, Effect.provide(Reactivity.layer)),
    );
    return Response.json(result);
  }

  private async testNestedRollback(): Promise<Response> {
    const result = await Effect.runPromise(
      Effect.gen(
        function* (this: TestDO) {
          const sql = yield* SqliteClient.make({
            db: this.ctx.storage.sql,
            storage: this.ctx.storage,
          });
          yield* sql`DELETE FROM users`;

          yield* Effect.gen(function* () {
            yield* sql`INSERT INTO users (name) VALUES (${"outer"})`;
            yield* Effect.gen(function* () {
              yield* sql`INSERT INTO users (name) VALUES (${"inner"})`;
              return yield* Effect.fail("inner failure");
            }).pipe(sql.withTransaction);
          }).pipe(sql.withTransaction, Effect.ignore);

          const rows = yield* sql`SELECT name FROM users ORDER BY id`;
          return { rows };
        }.bind(this),
      ).pipe(Effect.scoped, Effect.provide(Reactivity.layer)),
    );
    return Response.json(result);
  }
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const id = env.TEST_DO.idFromName("test");
    const stub = env.TEST_DO.get(id);
    return stub.fetch(request);
  },
};
