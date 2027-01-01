// Skeleton de carregamento (pedido do Dhiego em 01/01/2027): em vez de
// tela vazia ou "Carregando…" solto, mostra o esqueleto animado no
// formato aproximado do conteúdo que vem. Só entra onde o conteúdo
// demora (chunk de aba, leitura do servidor, pesquisa de IA); onde o
// cache responde na hora, nada de skeleton piscando à toa — a
// animação de entrada tem um atraso curto no CSS para nem aparecer
// se o conteúdo chegar em menos de ~150 ms.

function Linha({ w = '100%', h = 14 }: { w?: string; h?: number }) {
  return <div className="sk sk-line" style={{ width: w, height: h }} />;
}

export function SkeletonCards({ n = 4 }: { n?: number }) {
  return (
    <div className="skeleton-wrap" role="status" aria-label="Carregando">
      <div className="cards">
        {Array.from({ length: n }, (_, i) => (
          <div className="card" key={i}>
            <Linha w="55%" h={11} />
            <div style={{ marginTop: 12 }}><Linha w="70%" h={26} /></div>
            <div style={{ marginTop: 10 }}><Linha w="85%" h={11} /></div>
          </div>
        ))}
      </div>
    </div>
  );
}

export function SkeletonLista({ linhas = 5 }: { linhas?: number }) {
  return (
    <div className="skeleton-wrap" role="status" aria-label="Carregando">
      <div className="panel">
        <Linha w="240px" h={18} />
        <div style={{ marginTop: 16 }}>
          <Linha w="100%" h={38} />
        </div>
        {Array.from({ length: linhas }, (_, i) => (
          <div className="sk-row" key={i}>
            <Linha w={`${62 - (i % 3) * 9}%`} />
            <Linha w="90px" />
          </div>
        ))}
      </div>
    </div>
  );
}

export function SkeletonPainel({ linhas = 3 }: { linhas?: number }) {
  return (
    <div className="skeleton-wrap" role="status" aria-label="Carregando">
      <div className="panel">
        <Linha w="200px" h={18} />
        {Array.from({ length: linhas }, (_, i) => (
          <div style={{ marginTop: 14 }} key={i}>
            <Linha w={`${88 - (i % 3) * 12}%`} />
          </div>
        ))}
      </div>
    </div>
  );
}

export function SkeletonLinhas({ linhas = 2 }: { linhas?: number }) {
  return (
    <div className="skeleton-wrap" role="status" aria-label="Carregando">
      {Array.from({ length: linhas }, (_, i) => (
        <div style={{ marginTop: i ? 10 : 4 }} key={i}>
          <Linha w={`${82 - (i % 3) * 14}%`} h={13} />
        </div>
      ))}
    </div>
  );
}

// Esqueleto da troca de aba: formato parecido com a tela que vem.
export function SkeletonAba({ tab }: { tab: string }) {
  if (tab === 'dashboard' || tab === 'cash' || tab === 'receivables') {
    return (
      <>
        <SkeletonCards />
        <SkeletonPainel linhas={4} />
      </>
    );
  }
  if (tab === 'pos' || tab === 'compat' || tab === 'notices') {
    return <SkeletonPainel linhas={5} />;
  }
  return <SkeletonLista linhas={6} />;
}
