// Coarse airframe shape from an ICAO type designator or aircraft class (for the 3D model).
const RULES = [
  [/^(A3[3-5]\d|A38\d|B74\d|B76\d|B77\d|B78\d|IL96|MD11)/, 'widebody'],
  [/^(A31\d|A32\d|A2\d\d|BCS\d|B73\d|B3\dM|B75\d|MD8\d|C919)/, 'narrowbody'],
  [/^(E1\d\d|E2\d\d|E[1-9]\d$|CRJ\d|RJ\d\d|SU95|F70|F100|B46\d)/, 'regional'],
  [/^(AT[4-7]\d|DH8\w|ATP|SF34|D328|J328|SB20|L410|BE20|C208|PC12|B350)/, 'turboprop'],
  [/^(C25\w|C5\d\w|C68\w|C700|E55P|E50P|GLF\w|GLEX|GL\d\w|CL\d\d|FA\d\w|F2TH|F900|LJ\d\d|PC24|H25\w|PRM1)/, 'business'],
  [/^(EC\d\d|H1\d\d|H160|AS\d\d|A1\d9|B06|R44|R22|S76|AW\d\d|NH90|MI\d+|UH\d+)/, 'helicopter'],
  [/^(C1\d\d|C2\d\d|P28\w|PA\d\d|DA\d\d|SR2\d|BE\d\d|M20\w|TB\d\d)/, 'light'],
];

export function typeShape(typecode, aircraftClass = null) {
  const code = String(typecode ?? '').toUpperCase();
  for (const [pattern, shape] of RULES) if (code && pattern.test(code)) return shape;
  const cls = String(aircraftClass ?? '').toUpperCase();
  if (cls.startsWith('H')) return 'helicopter';
  if (/^L4J/.test(cls)) return 'widebody';
  if (/^L[23]J/.test(cls)) return 'narrowbody';
  if (/^L\dT/.test(cls)) return 'turboprop';
  if (/^L1P/.test(cls)) return 'light';
  return 'generic';
}
