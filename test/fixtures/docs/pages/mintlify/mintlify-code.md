<!-- lockstep fixture
site: mintlify.com/docs (Mintlify)
url: https://www.mintlify.com/docs/create/code.md
recorded: 2026-12-01
license: excerpt of Mintlify's public documentation, copyright Mintlify. Trimmed to at most 60 lines of vendor text for Lockstep's adapter tests; not for redistribution.
trim: markdown twin; first 13 outer fences kept with headings (four-backtick fences hold three-backtick ones), each body cut to its first line
-->
> ## Documentation Index
> ## Agent Instructions
# Format code
## Add code samples
### Inline code
```mdx theme={null}
To denote a `word` or `phrase` as code, enclose it in backticks (`).
```
### Code blocks
```java HelloWorld.java example icon=java lines theme={null}
class HelloWorld {
```
````mdx Format theme={null}
```java HelloWorld.java example lines icon="java"
````
## Code block options
### Option syntax
### Syntax highlighting
```java Syntax highlighting example theme={null}
class HelloWorld {
```
````mdx Format theme={null}
```java Syntax highlighting example
````
> ```json docs.json theme={null}
> {
> ```
### Twoslash
```ts twoslash Twoslash example theme={null}
type Pet = "cat" | "dog" | "hamster";
```
````mdx Format theme={null}
```ts twoslash Twoslash example
````
### Title
```javascript Example title theme={null}
const hello = "world";
```
```javascript title="utils/hello.js" theme={null}
const hello = "world";
```
````mdx Inline format theme={null}
```javascript Example title
````
````mdx title property format theme={null}
```javascript title="utils/hello.js"
````
### Icon
```javascript Icon example icon=square-js theme={null}
const hello = "world";
```
