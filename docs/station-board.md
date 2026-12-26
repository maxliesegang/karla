# Station board

The station board shows a stop's departures on an unattended screen. Configure it in the query
string, before the hash:

```text
?display=stop#/stop/europaplatz                    the whole stop
?display=stop#/stop/hauptbahnhof/vorplatz          one part of it
?display=platform&platform=2#/stop/europaplatz     one platform
?display=platform&platform=2,3#/stop/europaplatz   both sides of an island
```

| Parameter | Values | Default | Effect |
| --- | --- | --- | --- |
| `rows` | 3–20 | 8 | rows per page; the type size follows |
| `detail` | `note`, `via`, `off` | `note` | second line: operating note or else the route, the route, or nothing |
| `minMinutes` | 0–30 | 0 | hides departures sooner than this |
| `group` | `platform` | by time | orders by platform |
| `reloadMinutes` | 15–10080 | 1440 | reloads the page to pick up a new version |

`2`, `Gleis 2` and `Bstg. 2` name the same platform. If the feed does not report the configured
platform, the board lists those it does. Departures that do not fit on the screen are paged.
