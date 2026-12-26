const { transformSync } = require('esbuild');

/** Nock and the packages it uses are published as ES modules only, which Jest cannot read as they are. */
module.exports = {
  process: (code, file) => ({
    code: transformSync(code, { format: 'cjs', target: 'node24', sourcefile: file, define: { 'import.meta.url': '__importMetaUrl' }, banner: 'const __importMetaUrl = require("url").pathToFileURL(__filename).href;' }).code,
  }),
};
