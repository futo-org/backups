use component::bridge::{ClassInfo, ExportedFunction, Member, MemberKind, Reply, decode_error};
use component::{BoxFuture, Error, Result, ToJs};
use futures::FutureExt;
use js_compat::{JsObject, JsValue};
use napi::bindgen_prelude::Function;
use napi::{Env, bindgen_prelude};
use napi_derive::napi;

use crate::codec::{decode, decode_all, encode};
use crate::registry;
use crate::server;
use crate::world::{HostArguments, World, guarded, open_reply, panic_error, reply};

#[napi(catch_unwind)]
pub fn create_world(
    env: Env,
    host: Function<HostArguments, String>,
    poke: Function<(), ()>,
) -> bindgen_prelude::Result<u32> {
    World::create(env, host, poke)
}

fn within<T>(world: u32, work: impl FnOnce(&World) -> T) -> T {
    let world = World::find(world);
    let _inside = world.enter();
    let result = work(&world);
    if world.is_outermost() && world.has_ready_tasks() {
        world.host("schedule", 0, "");
    }
    result
}

fn within_and_drain(world: u32, work: impl FnOnce(&World)) {
    let world = World::find(world);
    let _inside = world.enter();
    work(&world);
    if world.is_outermost() {
        world.drain();
    }
}

#[napi(catch_unwind)]
pub fn drain(world: u32) {
    within_and_drain(world, |_| {});
}

#[napi(catch_unwind)]
pub fn settle(world: u32, id: f64, answer: String) {
    within_and_drain(world, |world| {
        let waiting = world.tables.pending.borrow_mut().remove(&(id as u64));
        if let Some(waiting) = waiting {
            let _ = waiting.send(open_reply(&answer));
        }
    });
}

#[napi(catch_unwind)]
pub fn push(world: u32, id: f64, event: String) {
    within_and_drain(world, |world| {
        if let Some(channel) = world.tables.channels.borrow().get(&(id as u64)) {
            let _ = channel.send(decode(&event));
        }
    });
}

#[napi(catch_unwind)]
pub fn abort(world: u32, reference: u32, reason: String) {
    within(world, |world| {
        let signal = world.tables.signals.borrow().get(&reference).cloned();
        if let Some(signal) = signal {
            signal.abort(decode_error(decode(&reason)));
        }
    });
}

#[napi(catch_unwind)]
pub fn construct(world: u32, reference: u32, class: String, arguments: String) -> String {
    within(world, |world| {
        let ClassInfo { construct, attach, .. } = registry::class(&class);
        reply(guarded(|| {
            let construct = construct
                .ok_or_else(|| Error::type_error(format!("{class} has no constructor marked for the bridge")))?;
            let instance = construct(decode_all(&arguments))?;
            attach(&*instance, reference);
            world.tables.instances.borrow_mut().insert(reference, instance);
            Ok(JsValue::Undefined)
        }))
    })
}

fn invoke_member(world: &World, reference: u32, owner: &str, index: u32, arguments: &str) -> Reply {
    let member = &registry::members(owner)[index as usize];
    let arguments = decode_all(arguments);
    if member.is_static {
        return (member.invoke)(None, arguments);
    }
    let instance = world.tables.instances.borrow().get(&reference).cloned();
    match instance {
        Some(instance) => (member.invoke)(Some(&*instance), arguments),
        None => Reply::Sync(Err(Error::type_error(format!(
            "{owner}.{} was called on an object that its constructor did not build",
            member.name
        )))),
    }
}

fn answer(world: &World, call: f64, work: BoxFuture<'static, Result<JsValue>>) {
    world.spawn(Box::pin(async move {
        let outcome = std::panic::AssertUnwindSafe(work).catch_unwind().await;
        let outcome = outcome.unwrap_or_else(|panic| Err(panic_error(panic)));
        World::current().host("reply", call as u64, &reply(outcome));
    }));
}

#[napi(catch_unwind)]
pub fn invoke(world: u32, reference: u32, owner: String, member: u32, call: f64, arguments: String) {
    within(world, |world| {
        let work = guarded(|| match invoke_member(world, reference, &owner, member, &arguments) {
            Reply::Async(work) => Ok(work),
            Reply::Sync(outcome) => Ok(Box::pin(std::future::ready(outcome)) as BoxFuture<'static, _>),
        });
        answer(world, call, work.unwrap_or_else(|error| Box::pin(std::future::ready(Err(error)))));
    });
}

#[napi(catch_unwind)]
pub fn invoke_sync(world: u32, reference: u32, owner: String, member: u32, arguments: String) -> String {
    within(world, |world| {
        reply(guarded(|| match invoke_member(world, reference, &owner, member, &arguments) {
            Reply::Sync(outcome) => outcome,
            Reply::Async(_) => Err(Error::type_error("an async member was called as a sync one")),
        }))
    })
}

#[napi(catch_unwind)]
pub fn call_function(world: u32, function: f64, call: f64, arguments: String) {
    within(world, |world| {
        let function = world.tables.functions.borrow().get(&(function as u64)).cloned();
        if let Some(ExportedFunction::Async(function)) = function.as_deref() {
            answer(world, call, function(decode_all(&arguments)));
        }
    });
}

#[napi(catch_unwind)]
pub fn call_function_sync(world: u32, function: f64, arguments: String) -> String {
    within(world, |world| {
        let function = world.tables.functions.borrow().get(&(function as u64)).cloned();
        reply(guarded(|| match function.as_deref() {
            Some(ExportedFunction::Sync(function)) => function(decode_all(&arguments)),
            _ => Err(Error::type_error("the function is not a sync one")),
        }))
    })
}

#[napi(catch_unwind)]
pub fn next_item(world: u32, stream: f64, call: f64) {
    within(world, |world| {
        let stream = world.tables.streams.borrow().get(&(stream as u64)).cloned();
        answer(
            world,
            call,
            Box::pin(async move {
                let Some(mut stream) = stream else {
                    return Ok(JsValue::Array(vec![].into()));
                };
                let item = stream.next().await.transpose()?;
                Ok(JsValue::Array(item.into_iter().collect()))
            }),
        );
    });
}

#[napi(catch_unwind)]
pub fn close_stream(world: u32, stream: f64) {
    within(world, |world| {
        let stream = world.tables.streams.borrow_mut().remove(&(stream as u64));
        if let Some(stream) = stream {
            stream.close();
        }
    });
}

#[napi(catch_unwind)]
pub fn serve(world: u32, role: String, providers: String, keeps_raw_body: bool) -> String {
    within(world, |world| {
        reply(guarded(|| {
            let (server, description) = server::start(&role, decode(&providers), keeps_raw_body)?;
            world.tables.servers.borrow_mut().insert(server.local_addr().port(), server);
            Ok(description.into())
        }))
    })
}

#[napi(catch_unwind)]
pub fn stop_serving(world: u32, port: u16) {
    within(world, |world| {
        let server = world.tables.servers.borrow_mut().remove(&port);
        if let Some(server) = server {
            tokio::spawn(server.stop());
        }
    });
}

fn describe(member: &Member) -> JsValue {
    let kind = match member.kind {
        MemberKind::Method => "method",
        MemberKind::Getter => "getter",
        MemberKind::Setter => "setter",
    };
    JsObject::new()
        .with("name", member.name)
        .with("kind", kind)
        .with("static", member.is_static)
        .with("async", member.is_async)
        .with("observable", member.observable)
        .with("arity", member.arity as f64)
        .into()
}

fn describe_all(members: &[Member]) -> JsValue {
    JsValue::Array(members.iter().map(describe).collect())
}

#[napi(catch_unwind)]
pub fn tables() -> String {
    let classes = registry::classes().map(|class| {
        let entry = JsObject::new()
            .with("dependencies", class.dependencies.to_js())
            .with("members", describe_all(class.members));
        (class.name, JsValue::Object(entry))
    });
    let modules = registry::modules().map(|(name, members)| (*name, describe_all(members)));
    let tables =
        JsObject::new().with("classes", classes.collect::<JsObject>()).with("modules", modules.collect::<JsObject>());
    encode(&tables.into())
}
