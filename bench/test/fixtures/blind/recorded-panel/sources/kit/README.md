# Harbor SDK

```sh
npm install harbor-sdk
```

```ts
import { Harbor } from "harbor-sdk";

const harbor = new Harbor({ token: process.env.HARBOR_TOKEN });
const customer = await harbor.customers.retrieve("string");
console.log(customer.name);
```
