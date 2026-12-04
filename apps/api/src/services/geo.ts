// Geometria simples na superfície da Terra (sem PostGIS). Sem dependência de HTTP.

export const EARTH_RADIUS_M = 6_371_000;

const rad = (deg: number): number => (deg * Math.PI) / 180;

// Distância em metros entre dois pontos (fórmula de haversine).
export const distanceM = (
  a: { lat: number; lng: number },
  b: { lat: number; lng: number },
): number => {
  const dLat = rad(b.lat - a.lat);
  const dLng = rad(b.lng - a.lng);
  const h =
    Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * EARTH_RADIUS_M * Math.asin(Math.min(1, Math.sqrt(h)));
};

// Retângulo que contém o círculo de busca: filtro barato (usa o índice de lat/lng) antes do
// cálculo exato da distância.
export const boundingBox = (
  center: { lat: number; lng: number },
  radiusM: number,
): { minLat: number; maxLat: number; minLng: number; maxLng: number } => {
  const dLat = (radiusM / EARTH_RADIUS_M) * (180 / Math.PI);
  const cosLat = Math.cos(rad(center.lat));
  // Perto dos polos o retângulo cobre todas as longitudes.
  const dLng = cosLat < 1e-6 ? 180 : Math.min(180, dLat / cosLat);
  return {
    minLat: Math.max(-90, center.lat - dLat),
    maxLat: Math.min(90, center.lat + dLat),
    minLng: Math.max(-180, center.lng - dLng),
    maxLng: Math.min(180, center.lng + dLng),
  };
};
