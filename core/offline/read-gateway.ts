/**
 * Porta entre o cliente HTTP (`core/api/request.ts`) e a cache de leitura do item 14.
 *
 * O AuthProvider instala a porta enquanto está montado. Fora dele — por exemplo nos testes do
 * próprio `request` — nada está instalado e o `request` comporta-se exatamente como antes: rede
 * apenas, nada é lido nem guardado.
 */
export type ReadGateway = {
  /** Sessão local (aberta sem rede com a opção ligada): GETs saem da cache, nunca da rede. */
  readonly localOnly: boolean;
  /** Existe corpo guardado para este caminho (o mesmo `path` que o `request` recebeu)? */
  has(path: string): boolean;
  /** Corpo guardado para este caminho, quando `has(path)` é verdadeiro. */
  read(path: string): unknown;
  /** Guarda o corpo de um GET autenticado bem-sucedido. Só faz alguma coisa com a opção ligada. */
  record(path: string, body: unknown): void;
};

let current: ReadGateway | null = null;

export function setReadGateway(gateway: ReadGateway | null): void {
  current = gateway;
}

export function getReadGateway(): ReadGateway | null {
  return current;
}
