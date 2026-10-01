export type Environment = 'dev' | 'test' | 'prod';

export function parseEnvironment(value: unknown): Environment {
  if (value === undefined) return 'dev';
  if (value === 'dev' || value === 'test' || value === 'prod') return value;
  throw new Error('Invalid environment. Use -c environment=dev, test, or prod.');
}
