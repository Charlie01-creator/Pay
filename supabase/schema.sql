-- Paste into Supabase > SQL Editor and run once. Sample prices and stock: edit them.
create table shoes (id int primary key, name text not null, price int not null check (price > 0));
create table stock (shoe int references shoes, size int, qty int not null check (qty >= 0), primary key (shoe, size));
create table orders (
  ref text primary key, items jsonb not null, amount int not null,
  name text not null, email text not null, phone text not null, address text not null,
  status text not null default 'pending' check (status in ('pending','paid','paid_no_stock','processing','dispatched','delivered','cancelled','refunded')),
  flw_id bigint, created_at timestamptz not null default now()
);
-- No policies: only the server's secret key can read or write.
alter table shoes enable row level security;
alter table stock enable row level security;
alter table orders enable row level security;

insert into shoes values (0,'Retro runner, silver navy',450000),(1,'Wingtip derby, black',260000),(2,'Retro court, forest green',230000);
insert into stock select s.id, g, 3 from shoes s, generate_series(38,44) g;

-- Marks an order paid and takes stock exactly once, all or nothing.
create function mark_paid(p_ref text, p_flw bigint) returns text language plpgsql set search_path = public as $$
declare o orders; i jsonb; have int; result text := 'paid';
begin
  select * into o from orders where ref = p_ref for update;
  if not found then return 'missing'; end if;
  if o.status <> 'pending' then return o.status; end if;
  for i in select value from jsonb_array_elements(o.items) order by value->>'shoe', value->>'size' loop
    select qty into have from stock where shoe = (i->>'shoe')::int and size = (i->>'size')::int for update;
    if coalesce(have,0) < (i->>'qty')::int then result := 'paid_no_stock'; end if;
  end loop;
  if result = 'paid' then
    for i in select value from jsonb_array_elements(o.items) loop
      update stock set qty = qty - (i->>'qty')::int where shoe = (i->>'shoe')::int and size = (i->>'size')::int;
    end loop;
  end if;
  update orders set status = result, flw_id = p_flw where ref = p_ref;
  return result;
end $$;
revoke execute on function mark_paid from public, anon, authenticated;
grant execute on function mark_paid to service_role;
