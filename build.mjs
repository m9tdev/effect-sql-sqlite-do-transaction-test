import * as esbuild from "esbuild"

await esbuild.build({
  entryPoints: ["src/worker.ts"],
  bundle: true,
  outfile: "dist/worker.js",
  format: "esm",
  target: "esnext",
  conditions: ["effect-smol"],
  // Replace dynamic import() in fromFileSystem (unused) with a stub
  // to avoid miniflare's "dynamic module specifiers unsupported" error
  plugins: [{
    name: "no-dynamic-import",
    setup(build) {
      build.onLoad({ filter: /Migrator\.ts$/ }, async (args) => {
        const fs = await import("fs")
        let contents = fs.readFileSync(args.path, "utf8")
        // Replace the dynamic import in fromFileSystem with a throw
        contents = contents.replace(
          /import\(\s*\/\*.*?\*\/\s*\/\*.*?\*\/\s*`\$\{directory\}\/\$\{basename\}`\s*\)/s,
          `Promise.reject(new Error("fromFileSystem not supported in workers"))`
        )
        return { contents, loader: "ts" }
      })
    }
  }]
})
