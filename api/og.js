import { ImageResponse } from '@vercel/og';

export const config = { runtime: 'edge' };

const HEADERS = {
  // Image is deterministic — cache aggressively on CDN, allow revalidation in browsers.
  'Cache-Control': 'public, max-age=3600, s-maxage=86400, stale-while-revalidate=604800',
};

export default function handler() {
  const response = new ImageResponse(
    {
      type: 'div',
      props: {
        style: {
          height: '100%',
          width: '100%',
          display: 'flex',
          flexDirection: 'column',
          justifyContent: 'space-between',
          padding: '70px',
          background: 'linear-gradient(135deg, #040c05 0%, #0a2012 50%, #061509 100%)',
          color: '#f0fdf4',
          fontFamily: 'sans-serif',
        },
        children: [
          {
            type: 'div',
            props: {
              style: { display: 'flex', alignItems: 'center', gap: '22px' },
              children: [
                {
                  type: 'div',
                  props: {
                    style: {
                      width: '74px',
                      height: '74px',
                      borderRadius: '18px',
                      background: 'linear-gradient(135deg, #10b981 0%, #047857 100%)',
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      boxShadow: '0 10px 30px rgba(16,185,129,0.35)',
                    },
                    children: {
                      type: 'svg',
                      props: {
                        width: '38',
                        height: '38',
                        viewBox: '0 0 24 24',
                        fill: 'none',
                        stroke: '#040c05',
                        strokeWidth: '2.4',
                        strokeLinecap: 'round',
                        strokeLinejoin: 'round',
                        children: [
                          { type: 'path', props: { d: 'M12 2L2 7l10 5 10-5-10-5z' } },
                          { type: 'path', props: { d: 'M2 17l10 5 10-5' } },
                          { type: 'path', props: { d: 'M2 12l10 5 10-5' } },
                        ],
                      },
                    },
                  },
                },
                {
                  type: 'div',
                  props: {
                    style: { display: 'flex', flexDirection: 'column' },
                    children: [
                      {
                        type: 'div',
                        props: {
                          style: { fontSize: '44px', fontWeight: 800, color: '#ffffff', letterSpacing: '-0.02em' },
                          children: 'LUX',
                        },
                      },
                      {
                        type: 'div',
                        props: {
                          style: { fontSize: '16px', color: '#34d399', letterSpacing: '0.22em', textTransform: 'uppercase', marginTop: '-4px' },
                          children: 'Furniture Cleaning',
                        },
                      },
                    ],
                  },
                },
              ],
            },
          },
          {
            type: 'div',
            props: {
              style: { display: 'flex', flexDirection: 'column', gap: '18px' },
              children: [
                {
                  type: 'div',
                  props: {
                    style: { fontSize: '72px', fontWeight: 800, lineHeight: 1.05, color: '#ffffff', letterSpacing: '-0.02em' },
                    children: 'Professional Upholstery Cleaning',
                  },
                },
                {
                  type: 'div',
                  props: {
                    style: { fontSize: '72px', fontWeight: 800, lineHeight: 1.05, color: '#34d399', letterSpacing: '-0.02em', fontStyle: 'italic' },
                    children: 'in Kent, Ohio',
                  },
                },
                {
                  type: 'div',
                  props: {
                    style: { fontSize: '26px', color: '#cbd5c7', marginTop: '12px', maxWidth: '900px', lineHeight: 1.35 },
                    children: 'Sofas · Sectionals · Carpets · Mattresses · Auto Interior — eco-safe, pet-friendly.',
                  },
                },
              ],
            },
          },
          {
            type: 'div',
            props: {
              style: { display: 'flex', alignItems: 'center', gap: '36px', fontSize: '24px', color: '#9fb8a3' },
              children: [
                { type: 'div', props: { children: '★★★★★ 5.0 · 23 reviews' } },
                { type: 'div', props: { style: { color: '#10b981' }, children: '·' } },
                { type: 'div', props: { children: '(234) 383-4292' } },
                { type: 'div', props: { style: { color: '#10b981' }, children: '·' } },
                { type: 'div', props: { children: 'luxfurniturecleaning.com' } },
              ],
            },
          },
        ],
      },
    },
    { width: 1200, height: 630 }
  );
  Object.entries(HEADERS).forEach(([k, v]) => response.headers.set(k, v));
  return response;
}
