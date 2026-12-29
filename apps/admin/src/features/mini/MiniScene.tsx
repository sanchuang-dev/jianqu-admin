/** Original pixel illustration. All artwork is inline and requires no external requests. */
export function MiniScene() {
  return <svg className="mini-scene" viewBox="0 0 172 49" aria-hidden="true" shapeRendering="crispEdges">
    <path fill="#acdfe9" d="M0 0h172v49H0z" />
    <path fill="#cae9dc" d="M0 13h172v36H0z" />
    <path fill="#ffeaac" d="M0 21h172v28H0z" />
    <path fill="#fffbbe" d="M135 5h8v1h2v2h2v3h1v5h-1v3h-2v2h-2v1h-8v-1h-2v-2h-2v-3h-1v-5h1V8h2V6h2z" />
    <path fill="#fffbe9" d="M4 14h7v-2h5V8h7V6h8v2h3v4h8v2h6v2H4zM113 12h6V9h3V7h4v2h3v2h5v2h-21zM147 19h6v-3h5v-2h9v2h5v4h-25zM28 19h7v1h-7zM6 19h19v1H6z" />
    <path fill="#8cc0ad" d="M0 26h9v-3h8v-2h5v2h5v3h17v-3h7v-3h5v-1h5v2h5v2h7v3h35v-2h8v-3h8v1h4v3h6v2h14v-3h6v-2h6v-2h7v2h5v20H0z"/>
    <path fill="#4d9595" d="M0 25h6v2h7v2h7v2h10v-3h8v-2h6v2h6v2h8v2h56v-2h7v-2h8v-1h3v2h6v2h12v-2h6v-2h8v-3h8v24H0z"/>
    <path fill="#82c6cb" d="M0 33h172v16H0z" />
    <path fill="#ffe6ac" d="M121 34h16v1h-16zM113 36h17v1h-17zM120 38h8v1h-8zM48 35h13v1H48zM54 37h15v1H54zM15 29h15v7H15z"/>
    <path fill="#d17146" d="M13 29h2v-2h2v-2h2v-2h6v2h2v2h2v2h3v2H13zM18 32h2v2h-2zM25 32h3v4h-3z" />
    <path fill="#317675" d="M0 26h2v-5h3v5h2v4h3v6h20v2h16v2h16v3h18v1h14v-1h15v-2h21v-2h6v-2h10v-5h2v-4h3v4h2v2h4v-6h2v-4h2v-5h3v5h2v4h2v4h4v17H0z"/>
    <path fill="#1e5157" d="M0 35h6v2h12v2h10v2h13v2h14v2h19v1h27v-1h16v-2h22v-3h10v-2h12v-3h11v14H0z"/>
    {Array.from({ length: 25 }, (_, i) => {
      const x = i * 7 + 3, y = 36 + Math.round(9 * Math.sin(x / 54)) + i % 3
      return <g key={i}><path fill="#76bb77" d={`M${x} ${y}h1v3h-1z`}/>
        {i % 3 !== 0 && <path fill={i % 2 ? '#ffcf63' : '#f1f9c5'} d={`M${x - 1} ${y - 1}h3v2h-3z`} />}</g>
    })}
    <path fill="#397979" d="M74 41h24v1H74z"/>
    <g transform="translate(66 4)">
      <path fill="#223745" d="M8 0h3v1h1v3h-1v4h18V4h-1V1h1V0h3v1h1v3h-2v5h2v2h2v3h3v2h2v10h-2v2h-4v2h-2v2h-5v2H13v-2H8v-2H6v-2H2v-2H0V16h2v-2h3v-3h2V9h2V4H7V1h1z"/>
      <path fill="#efa65e" d="M2 16h3v10H2zM35 16h3v10h-3zM6 13h2v-2h2V9h20v2h2v2h2v14h-2v2h-4v2H12v-2H8v-2H6z"/>
      <path fill="#ffeabc" d="M7 13h2v-2h3v-1h16v1h3v2h2v12h-2v2h-2v2H11v-2H9v-2H7z"/>
      <path fill="#fffdf1" d="M9 13h2v-1h5v1h-4v1H9zM2 17h2v4H2zM36 17h2v4h-2z"/>
      <path fill="#db6547" d="M9 1h2v2H9zM29 1h2v2h-2zM18 12h4v1h-4z"/>
      <path fill="#203543" d="M9 17h2v-2h18v2h2v8h-2v2H11v-2H9z" />
      <path fill="#ffda86" d="M13 19h1v-1h2v1h1v4h-4zM23 19h1v-1h2v1h1v4h-4zM18 23h1v1h2v-1h1v2h-4z" />
      <path fill="#fffbe8" d="M14 19h2v2h-2zM24 19h2v2h-2z" />
      <path fill="#fc9680" d="M11 23h2v1h-2zM27 23h2v1h-2z" />
    </g>
  </svg>
}
