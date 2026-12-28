// Tipos do recebimento de PDF por compartilhamento (folha do Android).
//
// O arquivo compartilhado por outro app é copiado para a cache do app na chegada. O que fica
// guardado entre aberturas do app é só a cópia em cache e o seu retrato (id, tamanho, hora); o
// URI original do outro app nunca é guardado nem reaberto depois.
export type PendingSharedPdf = {
  id: string;
  size: number;
  receivedAt: string;
  /** URI da cópia na cache do app (não é o URI original do outro app). */
  uri: string;
};

export type SharedPdfNoticeCode = 'TOO_LARGE' | 'UNREADABLE' | 'SOURCE_UNREADABLE' | 'SAVE_FAILED';

export type SharedPdfNotice = {
  code: SharedPdfNoticeCode;
  message: string;
};

/** Item que o expo-sharing entrega em getSharedPayloads() para um ACTION_SEND. */
export type SharedPdfPayload = {
  value: string;
  mimeType?: string;
  shareType?: string;
};

export type SharedPdfIntakeResult =
  | { status: 'none' }
  | { status: 'pending'; pending: PendingSharedPdf }
  | { status: 'rejected'; notice: SharedPdfNotice };
