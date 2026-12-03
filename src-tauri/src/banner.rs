//! macOS banners through `UNUserNotificationCenter`. tauri-plugin-notification posts through the deprecated
//! `NSUserNotificationCenter` (mac-notification-sys), which macOS 26 accepts with no error and never shows.
//! Checked on macOS 26 with a bundled probe app: from ~/Applications macOS asks for permission, from /tmp it answers
//! "Notifications are not allowed for this application", whatever the signature.

use block2::{DynBlock, RcBlock};
use objc2::rc::Retained;
use objc2::runtime::{Bool, NSObject, ProtocolObject};
use objc2::{define_class, msg_send, AllocAnyThread, DefinedClass};
use objc2_foundation::{NSBundle, NSError, NSObjectProtocol, NSString, NSUUID};
use objc2_user_notifications::{
    UNAuthorizationOptions, UNMutableNotificationContent, UNNotification, UNNotificationPresentationOptions, UNNotificationRequest,
    UNNotificationResponse, UNNotificationSound, UNUserNotificationCenter, UNUserNotificationCenterDelegate,
};

/// None outside a `.app` (`tauri dev` runs the bare binary): the center raises an exception there.
fn center() -> Option<Retained<UNUserNotificationCenter>> {
    NSBundle::mainBundle().bundlePath().to_string().ends_with(".app").then(UNUserNotificationCenter::currentNotificationCenter)
}

/// Shows a banner, after macOS's Allow prompt the first time. False outside a `.app`, for the caller's fallback.
pub fn show(title: &str, body: &str) -> bool {
    let Some(center) = center() else { return false };
    let content = UNMutableNotificationContent::new();
    content.setTitle(&NSString::from_str(title));
    content.setBody(&NSString::from_str(body));
    content.setSound(Some(&UNNotificationSound::defaultSound()));
    // Each banner its own id: a shared one would replace the last banner.
    let request = UNNotificationRequest::requestWithIdentifier_content_trigger(&NSUUID::new().UUIDString(), &content, None);
    let added = RcBlock::new(|err: *mut NSError| {
        if let Some(e) = unsafe { err.as_ref() } {
            tracing::warn!("banner not shown: {}", e.localizedDescription());
        }
    });
    let center2 = center.clone();
    // Answers at once once the user has chosen; the request then goes out on that answer.
    let asked = RcBlock::new(move |granted: Bool, err: *mut NSError| match unsafe { err.as_ref() } {
        Some(e) => tracing::warn!("banner not shown: {}", e.localizedDescription()),
        None if !granted.as_bool() => tracing::warn!("banner not shown: notifications are off for Gitnetix in System Settings"),
        None => center2.addNotificationRequest_withCompletionHandler(&request, Some(&added)),
    });
    center.requestAuthorizationWithOptions_completionHandler(UNAuthorizationOptions::Alert | UNAuthorizationOptions::Sound, &asked);
    true
}

define_class!(
    #[unsafe(super(NSObject))]
    #[name = "GitnetixBannerDelegate"]
    #[ivars = Box<dyn Fn()>]
    struct Delegate;

    unsafe impl NSObjectProtocol for Delegate {}

    unsafe impl UNUserNotificationCenterDelegate for Delegate {
        /// While Gitnetix is the active app (another of its windows in front), banners still show.
        #[unsafe(method(userNotificationCenter:willPresentNotification:withCompletionHandler:))]
        fn will_present(&self, _: &UNUserNotificationCenter, _: &UNNotification, done: &DynBlock<dyn Fn(UNNotificationPresentationOptions)>) {
            done.call((UNNotificationPresentationOptions::Banner | UNNotificationPresentationOptions::List | UNNotificationPresentationOptions::Sound,));
        }

        #[unsafe(method(userNotificationCenter:didReceiveNotificationResponse:withCompletionHandler:))]
        fn did_receive(&self, _: &UNUserNotificationCenter, _: &UNNotificationResponse, done: &DynBlock<dyn Fn()>) {
            (self.ivars())();
            done.call(());
        }
    }
);

/// Runs `f` when the user clicks one of the banners.
pub fn on_click(f: impl Fn() + 'static) {
    let Some(center) = center() else { return };
    let this = Delegate::alloc().set_ivars(Box::new(f) as Box<dyn Fn()>);
    let delegate: Retained<Delegate> = unsafe { msg_send![super(this), init] };
    center.setDelegate(Some(ProtocolObject::from_ref(&*delegate)));
    // The center holds its delegate weakly: this one lives as long as the app.
    std::mem::forget(delegate);
}