import { Body, Controller, Get, Module, Post, Query } from '@nestjs/common';
import { NestFactory, Reflector } from '@nestjs/core';
import { ApiResponse, DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import * as authDto from '@oracle/dto/api/auth.dto.ts';
import * as emailDto from '@oracle/dto/api/email.dto.ts';
import { cleanupOpenApiDoc, ZodSerializerDto, ZodSerializerInterceptor, ZodValidationPipe } from 'nestjs-zod';
import fs from 'node:fs';
import path from 'node:path';
import { lastValueFrom, of } from 'rxjs';
import { z } from 'zod';
import { Inputs, random, tagged } from '../../../http/tests/oracle/inputs.mjs';
import { moduleFunction } from '../../../testbridge/js/glue.mjs';
import { safeParse } from './rust.mjs';

const ROUNDS = Number(process.env.DTO_ROUNDS ?? 60);
const root = path.join(
  process.env.ORACLE_ROOT ?? path.resolve(import.meta.dirname, '../../../../..'),
  'packages/yucca-api/src/dto',
);
const files = fs
  .readdirSync(root, { recursive: true })
  .filter((file) => file.endsWith('.dto.ts'))
  .map((file) => file.replace('.dto.ts', ''))
  .toSorted();

const classes = [];
for (const file of files) {
  const module = await import(`@oracle/dto/${file}.dto.ts`);
  for (const [name, dto] of Object.entries(module).filter(([, dto]) => dto?.isZodDto)) {
    classes.push([`${file}/${name}`, dto]);
  }
}

const rust = Object.fromEntries(
  ['dtoNames', 'validateDto', 'serializeDto', 'validateTypedDto', 'serializeTypedDto', 'dtoDocument'].map((name) => [
    name,
    moduleFunction('dtos', name),
  ]),
);

const describeError = (error) => ({
  thrown: [error.constructor.name, error.name, error.message, error.getStatus?.(), tagged(error.getResponse?.())],
});

const settle = async (work) => {
  try {
    return { result: await work() };
  } catch (error) {
    return describeError(error);
  }
};

// zod names the class of an object from another realm, which is where Jest's structuredClone makes them.
const local = (value) => {
  if (Array.isArray(value)) {
    return Array.from(value, (item) => local(item));
  }
  if (typeof value !== 'object' || value === null) {
    return value;
  }
  return typeof value.getTime === 'function'
    ? new Date(value.getTime())
    : Object.fromEntries(Object.entries(value).map(([key, item]) => [key, local(item)]));
};

const text = ({ result, thrown }) => JSON.stringify(thrown ?? tagged(result));

const canEncode = (schema, value) => {
  try {
    return z.safeEncode(schema, value).success;
  } catch {
    return true;
  }
};

// Responses whose fields the service builds in another order than the schema puts them in, or sets to undefined.
const IN_SERVICE_ORDER = new Set([
  'api/apiToken/ApiTokenCreateResponseDto',
  'api/apiToken/ApiTokenDto',
  'api/apiToken/ApiTokenListResponseDto',
  'api/auth/DeviceFlowPollDto',
  'api/auth/DeviceFlowStartDto',
  'api/backupNotification/BackupNotificationSettingsDto',
  'api/session/UserSessionDto',
  'api/session/UserSessionListResponseDto',
  'billing/BillingDto',
  'storageOffer/StorageOfferDto',
  'storageOffer/StorageOfferListDto',
  'storageOffer/StorageOfferClaimsDto',
]);
const sorted = (value) => {
  if (Array.isArray(value)) {
    return value.map((item) => sorted(item));
  }
  return typeof value === 'object' && value !== null
    ? Object.fromEntries(
        Object.keys(value)
          .filter((key) => !value[key]?.$undefined)
          .toSorted()
          .map((key) => [key, sorted(value[key])]),
      )
    : value;
};

const structureOf = (schema) => {
  const { innerType, in: input, getter, ...def } = schema.def;
  const inner = innerType ?? input ?? getter?.();
  return inner ? structureOf(inner) : def;
};

/** The value once for each of its fields, also those it leaves out, with null in that field. */
const withNulls = (schema, value) => {
  const { type, shape, element } = structureOf(schema);
  if (type === 'array' && Array.isArray(value)) {
    return value.flatMap((item, index) => withNulls(element, item).map((changed) => value.with(index, changed)));
  }
  if (type !== 'object' || typeof value !== 'object' || value === null) {
    return [];
  }
  return Object.entries(shape).flatMap(([key, field]) =>
    [null, ...withNulls(field, value[key])].map((changed) => ({ ...value, [key]: changed })),
  );
};

const pipe = new ZodValidationPipe();
const validate = (dto, value) => settle(() => pipe.transform(value, { type: 'body', metatype: dto }));

const interceptor = new ZodSerializerInterceptor(new Reflector());
const serialize = (dto, value) => {
  const handler = () => {};
  ZodSerializerDto(dto)({}, 'handler', { value: handler });
  const context = { getHandler: () => handler, getClass: () => class {}, switchToHttp: () => ({}) };
  return settle(() => lastValueFrom(interceptor.intercept(context, { handle: () => of(value) })));
};

const decorate = (Class, method, decorators, parameters = []) => {
  const descriptor = Object.getOwnPropertyDescriptor(Class.prototype, method);
  for (const decorator of decorators) {
    decorator(Class.prototype, method, descriptor);
  }
  for (const [index, decorator] of parameters.entries()) {
    decorator(Class.prototype, method, index);
  }
};

const documentOf = async (dto, isQuery, hasOutput) => {
  class DtoController {
    body() {}
    query() {}
  }
  Controller()(DtoController);
  const responses = [
    ...(hasOutput ? [ApiResponse({ status: 202, type: dto.Output })] : []),
    ApiResponse({ status: 200, type: dto }),
  ];
  decorate(DtoController, 'body', [...responses, Post('body')], [Body()]);
  Reflect.defineMetadata('design:paramtypes', [dto], DtoController.prototype, 'body');
  if (isQuery) {
    decorate(DtoController, 'query', [Get('query')], [Query()]);
    Reflect.defineMetadata('design:paramtypes', [dto], DtoController.prototype, 'query');
  }
  class DtoModule {}
  Module({ controllers: [DtoController] })(DtoModule);
  const app = await NestFactory.create(DtoModule, { logger: false });
  const config = new DocumentBuilder().setTitle('').setDescription('').addServer('/').build();
  try {
    return cleanupOpenApiDoc(
      SwaggerModule.createDocument(app, config, { operationIdFactory: (_, methodKey) => methodKey }),
    );
  } finally {
    await app.close();
  }
};

const seedOf = (name) => [...name].reduce((seed, letter) => Math.imul(seed, 31) + letter.codePointAt(0), 20_260_715);

describe('the DTOs', () => {
  it('has every class of the original', () => {
    expect(rust.dtoNames().toSorted()).toEqual(classes.map(([name]) => name).toSorted());
    expect(classes.length).toBeGreaterThan(200);
  });

  describe.each(classes)('%s', (name, dto) => {
    it('validates requests', async () => {
      const source = random(seedOf(name));
      let accepted = 0;
      for (let round = 0; round < ROUNDS; round++) {
        const isValid = round % 3 === 0;
        const accepts = isValid && ((schema, value) => schema.safeParse(value).success);
        const value = local(new Inputs(source, true, accepts).value(dto.schema));
        const expected = await validate(dto, value);

        expect([value, text(await settle(() => rust.validateDto(name, value)))]).toEqual([value, text(expected)]);
        const typed = await settle(() => rust.validateTypedDto(name, value));
        const read = IN_SERVICE_ORDER.has(name) ? (answer) => JSON.stringify(sorted(JSON.parse(text(answer)))) : text;
        expect([value, read(typed)]).toEqual([value, read(expected)]);
        accepted += 'result' in expected ? 1 : 0;
      }
      expect(accepted).toBeGreaterThan(0);
    });

    it('refuses null where the original does', async () => {
      const inputs = new Inputs(random(seedOf(name) + 2), true, (schema, value) => schema.safeParse(value).success);
      const read = IN_SERVICE_ORDER.has(name) ? (answer) => JSON.stringify(sorted(JSON.parse(text(answer)))) : text;
      for (const value of withNulls(dto.schema, local(inputs.value(dto.schema))).map((changed) => local(changed))) {
        const expected = await validate(dto, value);
        expect([value, read(await settle(() => rust.validateTypedDto(name, value)))]).toEqual([value, read(expected)]);
      }
    });

    it('serializes responses', async () => {
      const source = random(seedOf(name) + 1);
      let accepted = 0;
      for (let round = 0; round < ROUNDS; round++) {
        const accepts = round % 3 === 0 && canEncode;
        const value = local(new Inputs(source, false, accepts).value(dto.schema));
        const expected = await serialize(dto, value);

        expect([value, text(await settle(() => rust.serializeDto(name, value)))]).toEqual([value, text(expected)]);
        if (dto.codec && 'result' in expected) {
          expect(JSON.stringify(rust.serializeTypedDto(name, value))).toBe(JSON.stringify(expected.result));
          accepted++;
        }
      }
      expect(!dto.codec || accepted > 0).toBe(true);
    });

    it.each([true, false])('describes itself, with its output: %s', async (hasOutput) => {
      const isQuery = /Query|Pagination/.test(name);

      const document = await settle(() => documentOf(dto, isQuery, hasOutput));
      const ported = await settle(() => rust.dtoDocument(name, isQuery, hasOutput));

      if (hasOutput && document.thrown) {
        expect(ported.thrown[2]).toBe(`[${dto.name}_Output] ${document.thrown[2]}`);
        return;
      }
      expect(JSON.stringify(ported)).toBe(JSON.stringify(document));
    });
  });
});

describe('the schemas used without a DTO', () => {
  const event = z.object({
    type: z.string(),
    data: z
      .object({
        to: z.array(z.string()).optional(),
        bounce: z.object({ type: z.string().optional(), message: z.string().optional() }).optional(),
      })
      .loose()
      .optional(),
  });

  it.each([
    [
      'parseResendWebhookEvent',
      event,
      emailDto.parseResendWebhookEvent,
      safeParse('dto.email', 'parseResendWebhookEvent'),
    ],
    [
      'DeviceConnectionNameSchema',
      authDto.DeviceConnectionNameSchema.optional(),
      (value) => authDto.DeviceConnectionNameSchema.optional().parse(value),
      (value) => safeParse('values', 'parseWith')('deviceConnectionName', value),
    ],
  ])('%s', (name, schema, original, ported) => {
    const source = random(seedOf(name));
    for (let round = 0; round < ROUNDS * 5; round++) {
      const value = local(new Inputs(source, true).value(schema));
      let expected;
      try {
        expected = { success: true, data: original(value) };
      } catch (error) {
        expected = { success: false, error: { issues: error.issues } };
      }
      expect([value, JSON.stringify(ported(value))]).toEqual([value, JSON.stringify(expected)]);
    }
  });
});
