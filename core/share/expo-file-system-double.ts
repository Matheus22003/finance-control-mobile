// Dublê em memória do expo-file-system para os testes do recebimento de PDF por compartilhamento.
// Imita só o que o app usa de File, Directory e Paths, incluindo o comportamento que importa aqui:
// - fontes content:// (o PDF compartilhado por outro app) que podem expirar/negar leitura e que
//   NÃO podem ser apagadas pelo app (delete lança, como no ContentProviderFile real);
// - arquivos e diretórios da cache do app em file:///cache, com create/write/bytes/text/delete.
// O módulo é importado pelo factory de vi.mock('expo-file-system') e pelos próprios testes, que
// compartilham o mesmo estado (fakeFs) e o resetam no beforeEach.

export type FakeSource = {
  bytes: Uint8Array | null;
  /** undefined = tamanho real; null = provedor não informou (0); número = tamanho informado. */
  declaredSize?: number | null;
  failRead?: boolean;
  failSize?: boolean;
};

export const fakeFs = {
  dirs: new Set<string>(),
  files: new Map<string, Uint8Array>(),
  sources: new Map<string, FakeSource>(),
  sourceReads: new Map<string, number>(),
  failWrite: null as null | ((uri: string, content: string | Uint8Array | ArrayBuffer) => boolean),
};

export const APP_CACHE = 'file:///cache';
export const APP_DOCUMENT = 'file:///document';

export const Paths = { cache: APP_CACHE, document: APP_DOCUMENT };

export function resetFakeFileSystem() {
  fakeFs.dirs.clear();
  fakeFs.files.clear();
  fakeFs.sources.clear();
  fakeFs.sourceReads.clear();
  fakeFs.failWrite = null;
}

function joinUri(parts: unknown[]): string {
  const texts = parts.map(part => (typeof part === 'string' ? part : String((part as { uri: string }).uri)));
  let out = (texts[0] ?? '').replace(/\/+$/, '');
  for (const part of texts.slice(1)) out += '/' + part.replace(/^\/+|\/+$/g, '');
  return out;
}

function copyBytes(source: Uint8Array): Uint8Array<ArrayBuffer> {
  const buffer = new ArrayBuffer(source.byteLength);
  const copy = new Uint8Array(buffer);
  copy.set(source);
  return copy;
}

const encoder = new TextEncoder();
const decoder = new TextDecoder();

class FakeFile {
  readonly uri: string;

  constructor(...parts: unknown[]) {
    this.uri = joinUri(parts);
  }

  get name() {
    return decodeURIComponent(this.uri.split('/').pop() ?? '');
  }

  get exists() {
    const source = fakeFs.sources.get(this.uri);
    if (source) return source.bytes !== null;
    return fakeFs.files.has(this.uri);
  }

  get size() {
    const source = fakeFs.sources.get(this.uri);
    if (source) {
      if (source.failSize) throw new Error('tamanho indisponível');
      if (source.bytes === null) throw new Error('URI expirado');
      if (source.declaredSize === null) return 0;
      return source.declaredSize ?? source.bytes.byteLength;
    }
    const file = fakeFs.files.get(this.uri);
    if (!file) throw new Error('arquivo não encontrado: ' + this.uri);
    return file.byteLength;
  }

  async bytes(): Promise<Uint8Array<ArrayBuffer>> {
    const source = fakeFs.sources.get(this.uri);
    if (source) {
      fakeFs.sourceReads.set(this.uri, (fakeFs.sourceReads.get(this.uri) ?? 0) + 1);
      if (source.failRead || source.bytes === null) throw new Error('permissão de leitura do URI expirou');
      return copyBytes(source.bytes);
    }
    const file = fakeFs.files.get(this.uri);
    if (!file) throw new Error('arquivo não encontrado: ' + this.uri);
    return copyBytes(file);
  }

  async text(): Promise<string> {
    return decoder.decode(await this.bytes());
  }

  create(options?: { intermediates?: boolean; overwrite?: boolean }) {
    if (fakeFs.sources.has(this.uri)) throw new Error('URI de outro app não é gravável');
    if (fakeFs.files.has(this.uri) && !options?.overwrite) throw new Error('arquivo já existe');
    ensureParentDirectory(this.uri, options?.intermediates === true);
    fakeFs.files.set(this.uri, new Uint8Array(0));
  }

  async write(content: string | Uint8Array | ArrayBuffer) {
    if (fakeFs.sources.has(this.uri)) throw new Error('UnsupportedOperationException');
    if (!fakeFs.files.has(this.uri)) throw new Error('arquivo precisa existir para escrever: ' + this.uri);
    if (fakeFs.failWrite?.(this.uri, content)) throw new Error('falha de escrita simulada');
    const bytes = typeof content === 'string'
      ? encoder.encode(content)
      : content instanceof Uint8Array ? copyBytes(content) : copyBytes(new Uint8Array(content));
    fakeFs.files.set(this.uri, bytes);
  }

  delete() {
    if (fakeFs.sources.has(this.uri)) throw new Error('UnsupportedOperationException: URI compartilhado não pode ser apagado');
    if (!fakeFs.files.delete(this.uri)) throw new Error('arquivo não existe: ' + this.uri);
  }
}

class FakeDirectory {
  readonly uri: string;

  constructor(...parts: unknown[]) {
    this.uri = joinUri(parts);
  }

  get name() {
    return decodeURIComponent(this.uri.split('/').pop() ?? '');
  }

  get exists() {
    return fakeFs.dirs.has(this.uri);
  }

  create(options?: { intermediates?: boolean; idempotent?: boolean }) {
    if (fakeFs.dirs.has(this.uri)) {
      if (options?.idempotent) return;
      throw new Error('diretório já existe');
    }
    ensureDirectoryChain(this.uri, options?.intermediates === true);
  }

  list(): (FakeDirectory | FakeFile)[] {
    if (!fakeFs.dirs.has(this.uri)) throw new Error('diretório não existe: ' + this.uri);
    const prefix = this.uri + '/';
    const out: (FakeDirectory | FakeFile)[] = [];
    for (const dir of fakeFs.dirs) {
      if (dir !== this.uri && dir.startsWith(prefix) && !dir.slice(prefix.length).includes('/')) out.push(new FakeDirectory(dir));
    }
    for (const uri of fakeFs.files.keys()) {
      if (uri.startsWith(prefix) && !uri.slice(prefix.length).includes('/')) out.push(new FakeFile(uri));
    }
    return out;
  }

  delete() {
    fakeFs.dirs.delete(this.uri);
  }
}

function ensureDirectoryChain(uri: string, intermediates: boolean) {
  const marker = uri.indexOf('://') + 3;
  const parent = uri.slice(0, uri.lastIndexOf('/'));
  if (parent.length <= marker) {
    fakeFs.dirs.add(uri);
    return;
  }
  if (!fakeFs.dirs.has(parent)) {
    if (!intermediates) throw new Error('diretório pai não existe: ' + parent);
    ensureDirectoryChain(parent, true);
  }
  fakeFs.dirs.add(uri);
}

function ensureParentDirectory(fileUri: string, intermediates: boolean) {
  const parent = fileUri.slice(0, fileUri.lastIndexOf('/'));
  if (!fakeFs.dirs.has(parent)) {
    if (!intermediates) throw new Error('diretório pai não existe: ' + parent);
    ensureDirectoryChain(parent, true);
  }
}

export function expoFileSystemDouble() {
  return { File: FakeFile, Directory: FakeDirectory, Paths };
}

// ---- Ajudantes para os testes ----

export function addSource(uri: string, bytes: Uint8Array | null, options: Omit<FakeSource, 'bytes'> = {}) {
  fakeFs.sources.set(uri, { bytes, ...options });
}

export function expireSource(uri: string) {
  const source = fakeFs.sources.get(uri);
  if (source) source.bytes = null;
  else fakeFs.sources.set(uri, { bytes: null });
}

export function readsOf(uri: string): number {
  return fakeFs.sourceReads.get(uri) ?? 0;
}

/** Nomes dos arquivos guardados na pasta shared-pdf da cache do app. */
export function sharedPdfCacheFiles(): string[] {
  const prefix = `${APP_CACHE}/shared-pdf/`;
  return [...fakeFs.files.keys()].filter(uri => uri.startsWith(prefix)).map(uri => uri.slice(prefix.length)).sort();
}

export function sharedPdfCacheBytes(name: string): Uint8Array | undefined {
  return fakeFs.files.get(`${APP_CACHE}/shared-pdf/${name}`);
}

/** Conteúdo que começa com a assinatura %PDF- e é preenchido até o tamanho pedido. */
export function pdfBytes(size: number, header = '%PDF-1.7\n'): Uint8Array {
  const head = encoder.encode(header);
  const out = new Uint8Array(Math.max(size, head.byteLength));
  out.set(head);
  for (let index = head.byteLength; index < out.byteLength; index += 1) out[index] = 0x20 + (index % 0x5f);
  return out;
}
