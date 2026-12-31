// These suites run real npm scripts in temporary repositories. Keep pnpm's
// injected config out of their stderr, which is part of the verification result.
for (const key of Object.keys(process.env)) {
  if (/^npm_config_/i.test(key)) delete process.env[key];
}
