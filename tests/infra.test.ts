import { test } from 'node:test';
import assert from 'node:assert/strict';
import { App, CfnResource } from 'aws-cdk-lib';
import { Template, Match } from 'aws-cdk-lib/assertions';
import { RetroStack } from '../infra/stack';
import { parseEnvironment } from '../infra/environment';

test('environment defaults to dev and rejects unsupported values', () => {
  assert.equal(parseEnvironment(undefined), 'dev');
  assert.throws(() => parseEnvironment('production'), /Invalid environment/);
});
for (const environment of ['dev', 'test', 'prod'] as const) {
  test(`${environment} has isolated private storage and authenticated inventory routes`, () => {
    const stack = new RetroStack(new App(), `RetroInventory-${environment}`, {
      environment, hostedZoneId: 'Z0123456789EXAMPLE',
      env: { account: '123456789012', region: 'us-east-1' },
    });
    const template = Template.fromStack(stack);
    template.hasResourceProperties('AWS::DynamoDB::Table', {
      TableName: `retro-inventory-items-${environment}`,
      KeySchema: [{ AttributeName: 'owner', KeyType: 'HASH' }, { AttributeName: 'id', KeyType: 'RANGE' }],
      PointInTimeRecoverySpecification: { PointInTimeRecoveryEnabled: true },
    });
    template.hasResourceProperties('AWS::Cognito::UserPool', { AdminCreateUserConfig: { AllowAdminCreateUserOnly: true } });
    for (const RouteKey of ['GET /items', 'POST /items', 'PUT /items/{id}', 'DELETE /items/{id}']) {
      template.hasResourceProperties('AWS::ApiGatewayV2::Route', { RouteKey, AuthorizationType: 'JWT' });
    }
    template.resourceCountIs('AWS::ApiGatewayV2::Route', 4);
    template.hasResourceProperties('AWS::S3::Bucket', { PublicAccessBlockConfiguration: {
      BlockPublicAcls: true, BlockPublicPolicy: true, IgnorePublicAcls: true, RestrictPublicBuckets: true,
    } });
    template.hasResourceProperties('AWS::CloudFront::Distribution', {
      DistributionConfig: { Aliases: environment === 'prod' ? ['retro.mphokie.com'] : Match.absent() },
    });
    template.resourceCountIs('AWS::Route53::HostedZone', 0);
    template.resourceCountIs('AWS::Route53::RecordSet', environment === 'prod' ? 2 : 0);
    template.resourceCountIs('AWS::CertificateManager::Certificate', environment === 'prod' ? 1 : 0);
    if (environment === 'prod') {
      for (const Type of ['A', 'AAAA']) {
        template.hasResourceProperties('AWS::Route53::RecordSet', {
          HostedZoneId: 'Z0123456789EXAMPLE', Name: 'retro.mphokie.com.', Type,
          AliasTarget: {
            DNSName: { 'Fn::GetAtt': [stack.getLogicalId(stack.node.findChild('Distribution').node.defaultChild as CfnResource), 'DomainName'] },
          },
        });
      }
      template.hasResourceProperties('AWS::CertificateManager::Certificate', {
        DomainName: 'retro.mphokie.com', ValidationMethod: 'DNS',
        DomainValidationOptions: [{ DomainName: 'retro.mphokie.com', HostedZoneId: 'Z0123456789EXAMPLE' }],
      });
      template.hasOutput('SiteUrl', { Value: 'https://retro.mphokie.com' });
      template.hasResourceProperties('AWS::ApiGatewayV2::Api', {
        CorsConfiguration: { AllowOrigins: ['https://retro.mphokie.com', 'http://localhost:5173'] },
      });
    } else assert.equal(stack.node.tryFindChild('Zone'), undefined);
  });
}

test('prod requires an existing hosted zone and the certificate region', () => {
  for (const hostedZoneId of [undefined, '', '   ']) {
    assert.throws(() => new RetroStack(new App(), 'MissingZone', {
      environment: 'prod', hostedZoneId, env: { region: 'us-east-1' },
    }), /hostedZoneId/);
  }
  assert.throws(() => new RetroStack(new App(), 'WrongRegion', {
    environment: 'prod', hostedZoneId: 'ZEXAMPLE', env: { region: 'us-west-2' },
  }), /us-east-1/);
});
