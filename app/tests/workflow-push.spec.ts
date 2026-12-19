import {test,expect} from "@playwright/test";
import {setup,capture} from "./workflow";
test("端末の通知を明示的に許可して解除できる",async ({page})=>{
  await setup(page,"device-notify");
  const writes:boolean[]=[];
  await page.route("**/api/tasks/push",route=>{
    if (route.request().method()==="POST") writes.push(route.request().postDataJSON().enabled);
    return route.fulfill({json:{publicKey:"test"}});
  });
  await page.addInitScript(()=>{
    Object.defineProperty(window,"Notification",{value:{requestPermission:async()=>"granted"}});
    Object.defineProperty(navigator,"serviceWorker",{value:{
      getRegistration:async()=>undefined, register:async()=>{},
      ready:Promise.resolve({pushManager:{subscribe:async()=>({endpoint:"https://fcm.googleapis.com/fcm/send/device",unsubscribe:async()=>true})}}),
    }});
  });
  await page.goto("/#notifications");
  await page.reload();
  await page.getByRole("button",{name:"通知をオンにする"}).click();
  await expect(page.getByText("この端末に返信待ちを通知します。")).toBeVisible();
  await capture(page,"push");
  await page.getByRole("button",{name:"通知をオフにする"}).click();
  await expect(page.getByText("この端末の通知を解除しました。")).toBeVisible();
  expect(writes).toEqual([true,false]);
});
