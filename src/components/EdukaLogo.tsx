import React from 'react';

interface EdukaLogoProps {
  size?: number;
  showWordmark?: boolean;
}

export const EdukaLogo: React.FC<EdukaLogoProps> = ({size = 34, showWordmark = true}) => {
  return (
    <span className="inline-flex items-center gap-2.5 select-none">
      <img
        src="/assets/aistudio/logo_cc8b6b33.jpg"
        alt="Logo EDUKA"
        referrerPolicy="no-referrer"
        style={{width: size, height: size}}
        className="rounded-lg object-cover bg-white p-0.5 border border-slate-200 shadow-xs shrink-0"
      />

      {showWordmark && (
        <span className="text-xl font-display font-extrabold tracking-tight leading-none">
          <span className="text-[#0E6B3D]">EDU</span>
          <span className="text-[#EA580C]">KA</span>
        </span>
      )}
    </span>
  );
};
