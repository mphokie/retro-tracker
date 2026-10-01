import { App } from 'aws-cdk-lib';
import { parseEnvironment } from './environment';
import { RetroStack } from './stack';

const app = new App();
const environment = parseEnvironment(app.node.tryGetContext('environment'));

new RetroStack(app, `RetroInventory-${environment}`, {
  environment,
  hostedZoneId: app.node.tryGetContext('hostedZoneId'),
  env: {
    account: process.env.CDK_DEFAULT_ACCOUNT,
    region: process.env.CDK_DEFAULT_REGION ?? 'us-east-1',
  },
});
