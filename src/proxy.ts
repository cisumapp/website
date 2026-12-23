import { clerkMiddleware, createRouteMatcher } from "@clerk/nextjs/server";

const isPublicRoute = createRouteMatcher([
  "/",
  "/downloads(.*)",
  "/privacy(.*)",
  "/license(.*)",
  "/login(.*)",
  "/sign-in(.*)",
  "/sign-up(.*)",
  "/api/webhooks(.*)",
  "/api/music/health(.*)",
  "/api/yt/audio(.*)",
  "/api/proxy(.*)",
  // Deep-link sharing: AASA, Android asset links, shortener API, and public landing pages.
  "/.well-known/apple-app-site-association",
  "/.well-known/assetlinks.json",
  "/api/share(.*)",
  "/song(.*)",
  "/playlist(.*)",
  "/artist(.*)",
  "/album(.*)",
]);

export default clerkMiddleware(async (auth, request) => {
  if (!isPublicRoute(request)) {
    await auth.protect();
  }
});

export const config = {
  matcher: [
    "/((?!_next|[^?]*\\.(?:html?|css|js(?!on)|jpe?g|webp|png|gif|svg|ttf|woff2?|ico|csv|docx?|xlsx?|zip|webmanifest|m4a|mp3|mp4|webm|wav|ogg)).*)",
    "/(api|trpc)(.*)",
  ],
};
