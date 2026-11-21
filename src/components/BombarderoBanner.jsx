import React from 'react';

export const BombarderoBanner = () => {
  return (
    <section
      id="bombardero-banner"
      className="relative w-full bg-black border-b border-neutral-900 select-none overflow-hidden"
    >
      <a
        href="https://bombarderowebzine.com"
        target="_blank"
        rel="noopener noreferrer"
        aria-label="Visitar Bombardero Webzine"
        className="block w-full group cursor-pointer focus:outline-none focus-visible:ring-2 focus-visible:ring-white/60"
      >
        <video
          src="/bombardero-banner.mp4"
          autoPlay
          loop
          muted
          playsInline
          preload="metadata"
          className="w-full h-auto block object-cover transition-opacity duration-300 group-hover:opacity-95"
        />
      </a>
    </section>
  );
};
