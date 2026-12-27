//! Mac notifications, for work that ends while the user is somewhere else. macOS asks once whether
//! DevLite may send them; without that the icon in the Dock jumps instead.

use tauri::{AppHandle, Manager, UserAttentionType};

/// `page`: the project tab it is about; a click brings it to the front.
pub fn send(app: &AppHandle, page: &str, title: &str, body: &str) {
    #[cfg(target_os = "macos")]
    if mac::available() {
        let (app2, page, title, body) = (app.clone(), page.to_owned(), title.to_owned(), body.to_owned());
        if app.run_on_main_thread(move || mac::send(&app2, page, &title, &body)).is_ok() {
            return;
        }
    }
    let _ = (title, body);
    bounce(app, page);
}

fn bounce(app: &AppHandle, page: &str) {
    if let Some(w) = app.get_webview(page).map(|v| v.window()) {
        let _ = w.request_user_attention(Some(UserAttentionType::Informational));
    }
}

#[cfg(target_os = "macos")]
#[allow(non_snake_case)]
mod mac {
    use std::sync::OnceLock;

    use block2::{DynBlock, RcBlock};
    use objc2::rc::Retained;
    use objc2::runtime::{Bool, NSObject, NSObjectProtocol, ProtocolObject};
    use objc2::{define_class, msg_send, AnyThread};
    use objc2_foundation::{NSBundle, NSError, NSString};
    use objc2_user_notifications::{
        UNAuthorizationOptions, UNMutableNotificationContent, UNNotification, UNNotificationPresentationOptions, UNNotificationRequest, UNNotificationResponse, UNNotificationSound,
        UNUserNotificationCenter, UNUserNotificationCenterDelegate,
    };
    use tauri::AppHandle;

    static APP: OnceLock<AppHandle> = OnceLock::new();

    /// macOS stops a program that asks for this without being an app (tests, `cargo run`).
    pub fn available() -> bool {
        let b = NSBundle::mainBundle();
        b.bundleIdentifier().is_some() && b.bundlePath().to_string().ends_with(".app")
    }

    define_class!(
        // SAFETY: NSObject has no subclassing rules, and the class has no state.
        #[unsafe(super(NSObject))]
        #[name = "DevLiteNotifications"]
        struct Delegate;

        unsafe impl NSObjectProtocol for Delegate {}

        unsafe impl UNUserNotificationCenterDelegate for Delegate {
            // Sent only when the project is not in view, so shown also while DevLite is in front.
            #[unsafe(method(userNotificationCenter:willPresentNotification:withCompletionHandler:))]
            fn will_present(&self, _center: &UNUserNotificationCenter, _n: &UNNotification, done: &DynBlock<dyn Fn(UNNotificationPresentationOptions)>) {
                done.call((UNNotificationPresentationOptions::Banner | UNNotificationPresentationOptions::Sound,));
            }

            #[unsafe(method(userNotificationCenter:didReceiveNotificationResponse:withCompletionHandler:))]
            fn did_receive(&self, _center: &UNUserNotificationCenter, r: &UNNotificationResponse, done: &DynBlock<dyn Fn()>) {
                let page = r.notification().request().identifier().to_string();
                if let Some(app) = APP.get() {
                    let app = app.clone();
                    std::thread::spawn(move || crate::commands::tabs::reveal(&app, &page));
                }
                done.call(());
            }
        }
    );

    fn center(app: &AppHandle) -> Retained<UNUserNotificationCenter> {
        let center = UNUserNotificationCenter::currentNotificationCenter();
        if APP.set(app.clone()).is_ok() {
            // SAFETY: a plain NSObject init.
            let d: Retained<Delegate> = unsafe { msg_send![Delegate::alloc(), init] };
            center.setDelegate(Some(ProtocolObject::from_ref(&*d)));
            // The centre does not hold it; it is wanted for as long as the app runs.
            std::mem::forget(d);
        }
        center
    }

    /// Asks for permission the first time (macOS remembers the answer), then sends.
    pub fn send(app: &AppHandle, page: String, title: &str, body: &str) {
        let content = UNMutableNotificationContent::new();
        content.setTitle(&NSString::from_str(title));
        content.setBody(&NSString::from_str(body));
        content.setSound(Some(&UNNotificationSound::defaultSound()));
        // One per project: a newer one takes the place of the one before.
        let request = UNNotificationRequest::requestWithIdentifier_content_trigger(&NSString::from_str(&page), &content, None);
        let app2 = app.clone();
        let answered = RcBlock::new(move |granted: Bool, _error: *mut NSError| {
            if granted.as_bool() {
                UNUserNotificationCenter::currentNotificationCenter().addNotificationRequest_withCompletionHandler(&request, None);
            } else {
                super::bounce(&app2, &page);
            }
        });
        center(app).requestAuthorizationWithOptions_completionHandler(UNAuthorizationOptions::Alert | UNAuthorizationOptions::Sound, &answered);
    }
}
