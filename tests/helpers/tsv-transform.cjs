// Match the production esbuild text loader for embedded tables.
module.exports = {
  process(text) {
    return { code: `module.exports = ${JSON.stringify(text)};` };
  },
};
