import {
  createRootRoute,
  HeadContent,
  Link,
  Outlet,
  Scripts,
  useLocation,
} from "@tanstack/react-router";
import { T, useLanguage } from "pagegraph/react";

import "../facts";

export const Route = createRootRoute({ component: Root });

function Root() {
  const language = useLanguage();
  const page = useLocation({ select: (location) => location.pathname });
  return (
    <html lang={language}>
      <head>
        <HeadContent />
      </head>
      <body>
        <nav>
          <Link to="/pricing">
            <T>Pricing</T>
          </Link>{" "}
          <Link to="/features">
            <T>Features</T>
          </Link>{" "}
          <Link to="/about">
            <T>About</T>
          </Link>{" "}
          {/* A plain link: each language is its own document. */}
          {language === "en" ? (
            <a href={`/es${page}`} hrefLang="es">
              Español
            </a>
          ) : (
            <a href={page} hrefLang="en">
              English
            </a>
          )}
        </nav>
        <Outlet />
        <Scripts />
      </body>
    </html>
  );
}
