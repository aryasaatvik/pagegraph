---
packages:
  pagegraph:
    type: minor
---

### `llms.txt` leaves out `noindex` pages

`llms.txt` and `llms-full.txt` omit pages whose robots value is `noindex` or `none`, even when
the route sets `llms`. You can still request the page's Markdown twin.
