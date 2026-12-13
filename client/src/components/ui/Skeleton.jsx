import React from 'react';

export default function Skeleton({
  className = '',
  rounded = 'rounded-xl',
  style,
}) {
  return (
    <div
      style={style}
      className={`animate-pulse bg-sv-skeleton border border-sv-border/50 ${rounded} ${className}`}
    />
  );
}
