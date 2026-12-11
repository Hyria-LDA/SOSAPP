# Imagens ilustrativas por padrão

Pasta reservada para as fotos de catálogo que serão adicionadas futuramente.

## Catálogo no Supabase

As imagens cadastradas em `public.padroes.imagem_url` são consultadas em lote e têm prioridade sobre os arquivos locais desta pasta. O catálogo público é compartilhado entre cards e detalhes, com cache de cinco minutos. Falhas temporárias mantêm o último catálogo disponível ou a arte local/genérica.

Anúncios antigos sem fotos reais também recebem a imagem correspondente ao seu `padrao_id`, sem regravar o anúncio nem criar registros em `fotos_materiais`. As imagens devem ser URLs HTTPS públicas; o armazenamento de padrões é separado do bucket de fotos dos usuários.

## Como cadastrar uma imagem local alternativa

1. Confirme no banco de **produção** o `id` da tabela `padroes`, junto com o nome do padrão e do fabricante. Nomes iguais podem existir em fabricantes diferentes; IDs de bancos de teste podem ser diferentes.
2. Salve a foto nesta pasta com o nome `<id-do-padrao>.jpg` (ou `.jpeg`, `.png`, `.webp`, `.avif`, com extensão minúscula). Use somente um arquivo por ID. Prefira uma imagem quadrada, de aproximadamente 800 × 800 pixels, otimizada para até 200 KB.
3. Publique a atualização do aplicativo/site com o arquivo incluído. O catálogo de imagens é descoberto na compilação; não exige alterar código nem atualizar os anúncios no banco.

Consulta opcional, somente de leitura, para conferir os IDs:

```sql
SELECT p.id AS padrao_id, f.nome AS fabricante, p.nome AS padrao
FROM public.padroes p
JOIN public.fabricantes f ON f.id = p.fabricante_id
ORDER BY f.nome, p.nome;
```

Esta etapa prepara arquivos no projeto. Não cria tela administrativa de upload. Para trocar a imagem, substitua o arquivo do mesmo padrão e publique novamente; os nomes gerados para os arquivos têm hash para atualizar o cache.

## Comportamento

- Foto real do anunciante tem prioridade, incluindo a ordem que ele escolheu.
- Anúncio sem foto usa a imagem do seu `padrao_id`, com o aviso **Imagem ilustrativa do padrão**.
- Sem imagem cadastrada, ou sem `padrao_id`, permanece a arte genérica **Anúncio sem foto**.
- Anúncios antigos sem fotos também passam a usar a imagem do padrão ao carregar a versão atualizada. Não há associação por texto nem tentativa de adivinhar o fabricante.
- Duplicatas de arquivo para o mesmo ID são ignoradas; nesses casos é usada a imagem genérica até que reste um único arquivo.
- Uma falha ao carregar foto real não a substitui por uma imagem de catálogo. Exclusões administrativas continuam mostrando **Fotos removidas na exclusão**.
- Nenhuma ilustração é gravada em `fotos_materiais`, enviada ao Storage ou incluída na moderação de fotos dos usuários.

As URLs do catálogo são carregadas por uma consulta compartilhada, com paginação quando necessário. Os arquivos locais continuam sendo alternativas. As imagens dos cards são carregadas conforme forem exibidas.


## Cache e versões leves — 11/12/2026

- O catálogo de URLs também é guardado no navegador/WebView, junto apenas dos catálogos públicos de marcas, padrões e espessuras. Anúncios, preços, estoque, sessões e planos não entram nesse cache persistente.
- O armazenamento tem versão de formato, limite de 64 entradas e de 1 milhão de caracteres (aproximadamente até 2 MB de texto UTF-16), e descarte de entradas com mais de 24 horas. Armazenamento indisponível não bloqueia o aplicativo.
- As consultas dos seletores mantêm as datas originais de atualização ao restaurar os dados. A revalidação das consultas continua funcionando; o catálogo de imagens mantém validade de cinco minutos em memória.
- Imagens de catálogo devem ter até 800 px no maior lado e preferencialmente WebP. Preserve proporção e cor; mantenha o original fora dos cards. Arquivos já menores não precisam ser recomprimidos.
- Cada nova imagem recebe outro caminho com hash do conteúdo. Nunca substitua os bytes de um arquivo com cache longo mantendo a mesma URL. Atualize `padroes.imagem_url` para o caminho novo.
- As imagens já utilizadas podem ser reaproveitadas pelo cache HTTP do navegador/WebView. Não há download antecipado das 324 imagens nem armazenamento de anúncios por service worker.
- Relatório, originais, versões leves e SQL de reversão desta carga estão na pasta local `Downloads/Catalogo-SOS-2026-12-08/otimizacao-20261211`.
