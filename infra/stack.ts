import {
  Stack,
  StackProps,
  CfnOutput,
  Duration,
  RemovalPolicy,
  Tags,
} from 'aws-cdk-lib';
import { Construct } from 'constructs';
import * as s3 from 'aws-cdk-lib/aws-s3';
import * as cloudfront from 'aws-cdk-lib/aws-cloudfront';
import * as origins from 'aws-cdk-lib/aws-cloudfront-origins';
import * as deployment from 'aws-cdk-lib/aws-s3-deployment';
import * as dynamodb from 'aws-cdk-lib/aws-dynamodb';
import * as cognito from 'aws-cdk-lib/aws-cognito';
import * as lambda from 'aws-cdk-lib/aws-lambda';
import { NodejsFunction } from 'aws-cdk-lib/aws-lambda-nodejs';
import * as apigw from 'aws-cdk-lib/aws-apigatewayv2';
import { HttpLambdaIntegration } from 'aws-cdk-lib/aws-apigatewayv2-integrations';
import { HttpUserPoolAuthorizer } from 'aws-cdk-lib/aws-apigatewayv2-authorizers';
import * as route53 from 'aws-cdk-lib/aws-route53';
import { CloudFrontTarget } from 'aws-cdk-lib/aws-route53-targets';
import * as acm from 'aws-cdk-lib/aws-certificatemanager';
import * as logs from 'aws-cdk-lib/aws-logs';
import { resolve } from 'node:path';
import type { Environment } from './environment';

export interface RetroStackProps extends StackProps {
  environment: Environment;
  hostedZoneId?: string;
}

export class RetroStack extends Stack {
  constructor(scope: Construct, id: string, props: RetroStackProps) {
    super(scope, id, props);
    Tags.of(this).add('Environment', props.environment);
    Tags.of(this).add('Application', 'retro-inventory');

    const customDomain = props.environment === 'prod';
    const domainName = 'retro.mphokie.com';
    const zoneId = props.hostedZoneId?.trim();
    if (customDomain && !zoneId)
      throw new Error('Prod requires -c hostedZoneId=YOUR_MPHOKIE_COM_ZONE_ID.');
    if (customDomain && this.region !== 'us-east-1')
      throw new Error('Deploy this stack in us-east-1 for the CloudFront certificate.');
    const zone = customDomain
      ? route53.HostedZone.fromHostedZoneAttributes(this, 'Zone', {
          hostedZoneId: zoneId!,
          zoneName: 'mphokie.com',
        })
      : undefined;
    const certificate = zone
      ? new acm.Certificate(this, 'Certificate', {
          domainName,
          validation: acm.CertificateValidation.fromDns(zone),
        })
      : undefined;

    const bucket = new s3.Bucket(this, 'Site', {
      bucketName: `retro-inventory-site-${props.environment}`,
      blockPublicAccess: s3.BlockPublicAccess.BLOCK_ALL,
      encryption: s3.BucketEncryption.S3_MANAGED,
      enforceSSL: true,
      removalPolicy: RemovalPolicy.RETAIN,
    });

    const distribution = new cloudfront.Distribution(this, 'Distribution', {
      defaultRootObject: 'index.html',
      domainNames: customDomain ? [domainName] : undefined,
      certificate,
      defaultBehavior: {
        origin: origins.S3BucketOrigin.withOriginAccessControl(bucket),
        viewerProtocolPolicy: cloudfront.ViewerProtocolPolicy.REDIRECT_TO_HTTPS,
        cachePolicy: cloudfront.CachePolicy.CACHING_OPTIMIZED,
        responseHeadersPolicy:
          cloudfront.ResponseHeadersPolicy.SECURITY_HEADERS,
      },
      priceClass: cloudfront.PriceClass.PRICE_CLASS_100,
    });

    const siteUrl = `https://${customDomain ? domainName : distribution.distributionDomainName}`;
    if (zone) {
      new route53.ARecord(this, 'Alias', {
        zone,
        recordName: 'retro',
        target: route53.RecordTarget.fromAlias(new CloudFrontTarget(distribution)),
      });
      new route53.AaaaRecord(this, 'AliasV6', {
        zone,
        recordName: 'retro',
        target: route53.RecordTarget.fromAlias(new CloudFrontTarget(distribution)),
      });
    }

    const table = new dynamodb.Table(this, 'Items', {
      tableName: `retro-inventory-items-${props.environment}`,
      partitionKey: { name: 'owner', type: dynamodb.AttributeType.STRING },
      sortKey: { name: 'id', type: dynamodb.AttributeType.STRING },
      billingMode: dynamodb.BillingMode.PAY_PER_REQUEST,
      pointInTimeRecoverySpecification: { pointInTimeRecoveryEnabled: true },
      removalPolicy: RemovalPolicy.RETAIN,
    });

    const pool = new cognito.UserPool(this, 'Users', {
      userPoolName: `retro-inventory-users-${props.environment}`,
      selfSignUpEnabled: false,
      signInAliases: { email: true },
      autoVerify: { email: true },
      standardAttributes: { email: { required: true, mutable: true } },
      passwordPolicy: {
        minLength: 12,
        requireDigits: true,
        requireLowercase: true,
        requireUppercase: true,
        requireSymbols: true,
      },
      accountRecovery: cognito.AccountRecovery.EMAIL_ONLY,
      removalPolicy: RemovalPolicy.RETAIN,
    });

    const client = pool.addClient('Web', {
      userPoolClientName: `retro-inventory-web-${props.environment}`,
      generateSecret: false,
      authFlows: { userSrp: true },
      preventUserExistenceErrors: true,
    });

    const fn = new NodejsFunction(this, 'ItemsHandler', {
      functionName: `retro-inventory-items-${props.environment}`,
      entry: resolve('backend/handler.ts'),
      runtime: lambda.Runtime.NODEJS_22_X,
      handler: 'handler',
      environment: {
        TABLE_NAME: table.tableName,
        ENVIRONMENT: props.environment,
        POWERTOOLS_SERVICE_NAME: 'retro-inventory-items',
        POWERTOOLS_LOG_LEVEL: 'INFO',
      },
      timeout: Duration.seconds(20),
      memorySize: 256,
      bundling: { minify: true, sourceMap: true, externalModules: [] },
      logGroup: new logs.LogGroup(this, 'ApiLogs', {
        logGroupName: `/aws/lambda/retro-inventory-items-${props.environment}`,
        retention: logs.RetentionDays.ONE_MONTH,
        removalPolicy: RemovalPolicy.DESTROY,
      }),
    });
    table.grantReadWriteData(fn);

    const api = new apigw.HttpApi(this, 'Api', {
      apiName: `retro-inventory-api-${props.environment}`,
      createDefaultStage: true,
      corsPreflight: {
        allowOrigins: [siteUrl, 'http://localhost:5173'],
        allowHeaders: ['authorization', 'content-type'],
        allowMethods: [
          apigw.CorsHttpMethod.GET,
          apigw.CorsHttpMethod.POST,
          apigw.CorsHttpMethod.PUT,
          apigw.CorsHttpMethod.DELETE,
        ],
        maxAge: Duration.hours(1),
      },
      defaultAuthorizer: new HttpUserPoolAuthorizer('SignIn', pool, {
        userPoolClients: [client],
      }),
    });
    const integration = new HttpLambdaIntegration('Items', fn);
    api.addRoutes({
      path: '/items',
      methods: [apigw.HttpMethod.GET, apigw.HttpMethod.POST],
      integration,
    });

    api.addRoutes({
      path: '/items/{id}',
      methods: [apigw.HttpMethod.PUT, apigw.HttpMethod.DELETE],
      integration,
    });

    new deployment.BucketDeployment(this, 'PublishSite', {
      destinationBucket: bucket,
      distribution,
      distributionPaths: ['/*'],
      sources: [
        deployment.Source.asset(resolve('dist')),
        deployment.Source.jsonData('config.json', {
          apiUrl: api.apiEndpoint,
          userPoolId: pool.userPoolId,
          userPoolClientId: client.userPoolClientId,
        }),
      ],
      cacheControl: [deployment.CacheControl.noCache()],
    });

    new CfnOutput(this, 'SiteUrl', { value: siteUrl });
    new CfnOutput(this, 'Environment', { value: props.environment });
    new CfnOutput(this, 'ApiLogGroupName', { value: fn.logGroup.logGroupName });
    new CfnOutput(this, 'ApiUrl', { value: api.apiEndpoint });
    new CfnOutput(this, 'UserPoolId', { value: pool.userPoolId });
    new CfnOutput(this, 'UserPoolClientId', { value: client.userPoolClientId });
  }
}
