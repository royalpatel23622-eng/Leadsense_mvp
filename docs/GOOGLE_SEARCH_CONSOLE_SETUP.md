# Google Search Console setup

Search Console ownership verification and indexing requests must be completed by the site owner. Code changes do not verify the domain, submit a sitemap to Google, or guarantee indexing.

## Add the site

1. Choose the **Domain** property in Google Search Console if you control the whole domain. Enter the domain without `https://` or a path. A Domain property includes its HTTP/HTTPS and subdomain variants.
2. Google will show a DNS TXT value. Open the DNS settings at the domain provider and add that value at the root (`@`) of the domain.
3. Save the DNS record. Wait for DNS propagation; this can take from a few minutes to longer depending on the provider.
4. Return to Search Console and select **Verify**. Keep the DNS record in place so ownership remains verified.

For a URL-prefix property such as `https://leadsense-mvp.onrender.com/`, use the HTML-tag or other offered verification method. If using the HTML meta tag, set the `SEARCH_CONSOLE_VERIFICATION_TOKEN` Render environment variable to the token only, then redeploy after reviewing the change. Do not paste an entire meta tag. The token is not committed to Git.

## Submit the sitemap

1. Open the verified Search Console property.
2. Select **Sitemaps** in the left menu.
3. Enter `sitemap.xml` and submit it.
4. Confirm Google reports that it fetched the sitemap. A successful fetch is not the same as indexing every URL.

The app's sitemap is at `https://YOUR_PUBLIC_DOMAIN/sitemap.xml`. Check that `/robots.txt` links to the same sitemap URL before submitting.

## Inspect and request indexing

1. Use **URL inspection** and enter the full URL for a public page such as `/`, `/youtube-discovery`, or `/website-intelligence`.
2. Review the live test, selected canonical, crawl access, and indexing status.
3. If a page is eligible and recently changed, select **Request indexing**. Google limits requests and may take days or longer to recrawl.
4. Do not request indexing for `/app`, account pages, or API routes. Those are intentionally excluded.

## Monitor

Review the Page indexing, Sitemaps, Manual actions, Security issues, and Core Web Vitals reports. Fix the source issue first, then allow Google to recrawl. A noindex page is intentionally excluded. A robots.txt block prevents crawling but does not itself secure a route; LeadSense's app security is enforced by server authentication and authorization.

Google chooses whether and how to index pages. Correct metadata, structured data, and a submitted sitemap improve clarity and discovery but cannot promise rankings, rich results, or inclusion.
