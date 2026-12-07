import {
  DomainValidatorService,
  InvalidDomainError,
} from './domain-validator.service';

describe('DomainValidatorService', () => {
  let validator: DomainValidatorService;

  beforeEach(() => {
    validator = new DomainValidatorService();
  });

  it('accepts and canonicalises valid public domains', () => {
    expect(validator.validateAndNormalize('example.com')).toBe('example.com');
    expect(validator.validateAndNormalize('  Example.COM. ')).toBe(
      'example.com',
    );
    expect(validator.validateAndNormalize('MAIL.Example.com.')).toBe(
      'mail.example.com',
    );
    expect(validator.validateAndNormalize('shop.example.com')).toBe(
      'shop.example.com',
    );
    expect(validator.validateAndNormalize('domainpulse.aclclouds.online')).toBe(
      'domainpulse.aclclouds.online',
    );
    expect(validator.validateAndNormalize('api.staging.example.com')).toBe(
      'api.staging.example.com',
    );
    expect(validator.validateAndNormalize('mail.sub.example.co.uk')).toBe(
      'mail.sub.example.co.uk',
    );
  });

  it('converts internationalised domain names using IDNA punycode', () => {
    expect(validator.validateAndNormalize('münchen.de')).toBe(
      'xn--mnchen-3ya.de',
    );
  });

  it('rejects empty and malformed domains', () => {
    for (const bad of [
      '',
      '   ',
      'example..com',
      'singlelabel',
      '-bad.com',
      'bad-.com',
      '123.456',
    ]) {
      expect(() => validator.validateAndNormalize(bad)).toThrow(
        InvalidDomainError,
      );
    }
  });

  it('rejects URLs with schemes, paths, queries, fragments, or ports', () => {
    for (const url of [
      'https://example.com',
      'http://example.com',
      'example.com/path',
      'example.com?a=1',
      'example.com#frag',
      'example.com:443',
      'user@example.com',
    ]) {
      expect(() => validator.validateAndNormalize(url)).toThrow(
        InvalidDomainError,
      );
    }
  });

  it('rejects IP address literals', () => {
    for (const ip of [
      '127.0.0.1',
      '8.8.8.8',
      '169.254.169.254',
      '::1',
      '[::1]',
    ]) {
      expect(() => validator.validateAndNormalize(ip)).toThrow(
        InvalidDomainError,
      );
    }
  });

  it('rejects localhost, internal, and reserved hostnames', () => {
    for (const host of [
      'localhost',
      'api.localhost',
      'printer.local',
      'db.internal',
      'router.lan',
      'corp.localdomain',
      '10.0.0.1.arpa',
    ]) {
      expect(() => validator.validateAndNormalize(host)).toThrow(
        InvalidDomainError,
      );
    }
  });

  it('rejects a name that is itself a public suffix', () => {
    for (const host of ['co.uk', 'uk', 'com']) {
      expect(() => validator.validateAndNormalize(host)).toThrow(
        InvalidDomainError,
      );
    }
  });

  it('accepts a name under a private suffix (github.io) because only the ICANN section counts', () => {
    expect(validator.validateAndNormalize('foo.github.io')).toBe(
      'foo.github.io',
    );
  });

  it('rejects domains whose TLD is not a recognised public suffix', () => {
    for (const host of [
      'example.zzz',
      'test.notatld',
      'shop.example.invalidtld',
    ]) {
      expect(() => validator.validateAndNormalize(host)).toThrow(
        InvalidDomainError,
      );
    }
  });
});
