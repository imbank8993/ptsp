'use client';

import type { SelectHTMLAttributes } from 'react';

type FormSelectProps = SelectHTMLAttributes<HTMLSelectElement>;

/** Native select dengan ikon panah yang sama seperti InlineSelect di acca-new. */
export default function FormSelect({ className = '', children, ...props }: FormSelectProps) {
  return (
    <span className="ptsp-select-wrap">
      <select {...props} className={`ptsp-input ptsp-select ${className}`.trim()}>
        {children}
      </select>
      <svg className="ptsp-select-icon" viewBox="0 0 24 24" aria-hidden="true">
        <path d="M12 13.172l4.95-4.95 1.414 1.414L12 16l-6.364-6.364L7.05 8.222z" />
      </svg>
    </span>
  );
}
