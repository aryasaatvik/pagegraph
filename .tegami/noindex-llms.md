---
packages:
  pagegraph:
    type: minor
---

### `llms.txt` leaves out `noindex` pages

`llms.txt` and `llms-full.txt` no longer list a page whose robots value is `noindex` or `none`,
even when its route sets `llms`. Its Markdown twin still works.
