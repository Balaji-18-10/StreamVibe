import { Link } from 'react-router-dom';

export default function NotFound() {
  return (
    <div className="min-h-screen bg-sv-bg flex items-center justify-center">
      <div className="text-center">
        <h1 className="text-8xl font-black text-brand-500 mb-4">404</h1>
        <p className="text-2xl font-bold text-sv-text mb-2">Page Not Found</p>
        <p className="text-sv-text-muted mb-8">The page you are looking for does not exist.</p>
        <Link to="/" className="btn-primary">Go Home</Link>
      </div>
    </div>
  );
}
