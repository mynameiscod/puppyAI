module.exports = {
  testEnvironment: 'node',
  roots: ['<rootDir>/test'],
  testTimeout: 60000,
  transform: { '^.+\\.ts$': ['ts-jest', { diagnostics: false, tsconfig: { isolatedModules: true, module: 'CommonJS', moduleResolution: 'Node', target: 'ES2022', esModuleInterop: true } }] },
  moduleNameMapper: { '^@puppy/shared$': '<rootDir>/../shared/src/index.ts' },
};
