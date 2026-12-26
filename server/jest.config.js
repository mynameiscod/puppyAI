/** Used by the Nock tests only. */
const ESM_ONLY = '[/\\\\](nock|@mswjs|@open-draft|is-node-process|outvariant|rettime)[/\\\\]';

module.exports = {
  testEnvironment: 'node',
  roots: ['<rootDir>/test'],
  testTimeout: 60000,
  transform: { '^.+\\.ts$': ['ts-jest', { diagnostics: false, tsconfig: { isolatedModules: true, module: 'CommonJS', moduleResolution: 'Node', target: 'ES2022', esModuleInterop: true } }],
    [`node_modules${ESM_ONLY}.+\\.m?js$`]: '<rootDir>/test/esm-to-cjs.cjs' },
  transformIgnorePatterns: [`node_modules(?!${ESM_ONLY})`],
  moduleNameMapper: { '^@puppy/shared$': '<rootDir>/../shared/src/index.ts' },
};
