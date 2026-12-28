// Mensagens da importação de PDF, compartilhadas entre a tela e o recebimento por compartilhamento.
// Os textos dos códigos do servidor são os mesmos de antes (tela de importação). As mensagens
// "SHARED_PDF_*" são do recebimento pelo Android, antes de qualquer envio ao servidor.
export const PDF_TOO_LARGE_MESSAGE = 'O PDF pode ter até 5 MiB.';
export const PDF_UNREADABLE_MESSAGE = 'Não conseguimos ler este PDF. Se for uma foto ou digitalização (imagem), baixe o extrato original em PDF pelo site ou app do banco.';
export const PDF_IMPORT_GENERIC_MESSAGE = 'Não foi possível ler os lançamentos deste PDF. Confira se ele tem texto selecionável (não é foto ou digitalização) e no máximo 20 páginas.';

export const SHARED_PDF_TOO_LARGE_MESSAGE = 'O PDF recebido passa do limite de 5 MiB e não foi importado. Compartilhe um arquivo de até 5 MiB.';
export const SHARED_PDF_UNREADABLE_MESSAGE = 'Não conseguimos ler este PDF: o arquivo recebido não parece um PDF válido. Se for uma foto ou digitalização (imagem), baixe o extrato original em PDF pelo site ou app do banco.';
export const SHARED_PDF_SOURCE_UNREADABLE_MESSAGE = 'Não conseguimos abrir o PDF recebido do outro app. Compartilhe o arquivo novamente ou toque em Selecionar PDF.';
export const SHARED_PDF_SAVE_FAILED_MESSAGE = 'Não conseguimos guardar o PDF recebido no app. Tente novamente ou toque em Selecionar PDF.';
export const SHARED_PDF_UNAVAILABLE_MESSAGE = 'O PDF recebido não está mais disponível no app. Compartilhe o arquivo novamente ou toque em Selecionar PDF.';

export function pdfImportCodeMessage(code: string | null) {
  switch (code) {
    case 'PDF_PASSWORD_REQUIRED':
      return 'Este PDF pede senha para abrir. Baixe no banco a versão sem senha (ou use o extrato em PDF normal) e importe de novo.';
    case 'PDF_NO_SUPPORTED_ROWS':
      return 'O PDF abriu, mas não encontramos lançamentos nele. Confira se é um extrato ou uma fatura (não um comprovante ou resumo) e se o texto pode ser selecionado.';
    case 'PDF_UNREADABLE':
      return PDF_UNREADABLE_MESSAGE;
    case 'PDF_TOO_MANY_PAGES':
      return 'Este PDF tem páginas demais. Importe um período menor, de até 20 páginas.';
    default:
      return null;
  }
}
