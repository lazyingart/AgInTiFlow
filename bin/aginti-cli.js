#!/usr/bin/env node
import fs from "node:fs";

const argv = process.argv.slice(2);

function fail(error) {
  console.error(error);
  process.exit(1);
}

try {
  if (["--version", "version", "-v"].includes(argv[0])) {
    const packageJson = JSON.parse(fs.readFileSync(new URL("../package.json", import.meta.url), "utf8"));
    console.log(packageJson.version);
  } else if (argv[0] === "api") {
    import("../src/personal-api-cli.js")
      .then(({ personalApiCommand }) => personalApiCommand(argv.slice(1)))
      .catch(error => fail(error.message));
  } else if (argv[0] === "defaults") {
    // Settings need neither the Agent runtime nor third-party dependencies.
    import("../src/cli-provider-defaults.js")
      .then(({ cliProviderDefaultsCommand }) => console.log(JSON.stringify(cliProviderDefaultsCommand(argv.slice(1)))))
      .catch(fail);
  } else {
    import("../src/cli.js")
      .then(({ main }) => main(argv))
      .catch(fail);
  }
} catch (error) {
  fail(error);
}
