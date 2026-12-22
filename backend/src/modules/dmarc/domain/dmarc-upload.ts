import { registrableDomain } from '../../../common/domain/registrable-domain';

export interface UploadedReportFile {
  originalname: string;
  mimetype: string;
  size: number;
  buffer: Buffer;
}

export function isSupportedUpload(file: UploadedReportFile): boolean {
  const ext = file.originalname.toLowerCase();
  if (/\.(xml|gz|zip|eml)$/.test(ext)) return true;
  const head = file.buffer.subarray(0, 1024);
  if (head.subarray(0, 2).equals(Buffer.from([0x1f, 0x8b]))) return true;
  if (head.subarray(0, 4).equals(Buffer.from([0x50, 0x4b, 0x03, 0x04])))
    return true;
  const text = head.toString('utf8');
  return text.includes('<feedback') || text.startsWith('From ');
}

export function safeExtension(fileName: string): string {
  const match = /\.([a-z0-9]{1,8})$/i.exec(fileName);
  const extension = match?.[1]?.toLowerCase();
  return ['xml', 'gz', 'zip', 'eml'].includes(extension ?? '')
    ? extension!
    : 'bin';
}

export function recordMatchesDomain(
  headerFrom: string,
  managedDomain: string,
): boolean {
  const lowerHeader = headerFrom.toLowerCase();
  const lowerManaged = managedDomain.toLowerCase();
  if (lowerHeader === lowerManaged) return true;
  // Sub/parent-domain matches only count when the shorter name is a real
  // registrable domain, never a bare public suffix such as "co.uk" or "com".
  if (
    lowerHeader.endsWith(`.${lowerManaged}`) &&
    registrableDomain(lowerManaged)
  )
    return true;
  if (
    lowerManaged.endsWith(`.${lowerHeader}`) &&
    registrableDomain(lowerHeader)
  )
    return true;
  const headerRoot = registrableDomain(lowerHeader);
  const managedRoot = registrableDomain(lowerManaged);
  return Boolean(headerRoot && managedRoot && headerRoot === managedRoot);
}
