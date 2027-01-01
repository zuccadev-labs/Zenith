---
description: "Clases que se crean con el servidor en marcha, con etiquetas y tipos para pintarlas en una interfaz, y registros que entran y salen en CSV."
tipo: guia
---

# ¿Cómo dejo que mis usuarios creen sus propios objetos?

Con la pieza `metadata`: tu panel crea clases y campos con el servidor en marcha, y guarda de cada uno lo que hace falta
para pintarlo (nombre visible, icono, opciones de una lista). Con la pieza `csv`, además, los datos entran y salen en un
archivo. Las dos vienen encendidas.

Si las clases las decides tú y no cambian en producción, usa mejor
[clases definidas en código](./07-cloud-code.md#clases-definidas-en-código).

```bash title="Un atajo para las peticiones"
export ZEN=http://localhost:1409 APP=miapp       # TOKEN: el sessionToken del usuario; MASTER_KEY: la master key
pedir() { curl -sS -X "$1" "$ZEN$2" -H "X-Parse-Application-Id: $APP" -H "Content-Type: application/json" "${@:3}"; }
zen()   { pedir "$1" "$2" -H "X-Parse-Session-Token: $TOKEN" ${3:+-d "$3"}; }      # como el usuario
admin() { pedir "$1" "$2" -H "X-Parse-Master-Key: $MASTER_KEY" ${3:+-d "$3"}; }    # como el servidor
```

## Crear un objeto

Con las peticiones de abajo, o a mano en el [panel de desarrollo](./42-panel-de-desarrollo.md): «Datos», «Clases a medida».

```bash
admin POST /zen/metadata/objects '{
  "name": "Obra", "namePlural": "Obras", "icon": "casco",
  "fields": [
    { "name": "direccion", "type": "String", "label": "Dirección", "required": true },
    { "name": "presupuesto", "type": "Currency", "label": "Presupuesto", "currency": "EUR" },
    { "name": "estado", "type": "Select", "label": "Estado", "options": [
      { "value": "curso", "label": "En curso" }, { "value": "acabada", "label": "Acabada" }
    ] }
  ]
}'
admin POST /zen/metadata/objects/Obra/fields '{ "name": "cliente", "type": "Pointer", "targetClass": "_User" }'
```

El objeto es una clase como las demás. Sus registros se guardan con cualquier SDK de Parse o por `/classes`:

```bash
zen POST /classes/Obra '{ "direccion": "Calle Mayor 1", "presupuesto": 12000, "estado": "curso" }'
zen POST /classes/Obra '{ "direccion": "Calle Mayor 1", "presupuesto": "mucho" }'   # 111: no es un número
zen POST /classes/Obra '{ "presupuesto": 1 }'                                       # 142: falta la dirección
```

Las rutas de `/zen/metadata` piden la master key: quién puede crear objetos lo decides en tu servidor.

:::caution[Los permisos van aparte]

Una clase nueva deja crear y leer a cualquier usuario con sesión; el registro lleva la ACL de quien lo crea. Si no es lo
que quieres, ponle sus [permisos de clase](./05-seguridad.md#permisos-de-clase-clp) antes de darla a usar.

:::

## Los tipos

Un campo se guarda con un tipo de Parse, y eso es lo que Zenith comprueba:

| Se guarda como     | Tipos                                                   |
| ------------------ | ------------------------------------------------------- |
| Texto              | `String`, `Text`, `Email`, `Phone`, `URL`, `Select`     |
| Número             | `Number`, `Currency`, `Rating`, `Position`              |
| `Boolean`          | `Boolean`                                               |
| Fecha de Parse     | `Date`, `DateTime`                                      |
| Lista              | `Array`, `MultiSelect`                                  |
| Objeto             | `JSON`, `RichText`, `Address`, `FullName`               |
| Puntero o relación | `Pointer`, `Relation` (los dos necesitan `targetClass`) |

Lo que un tipo añade es para tu interfaz: Zenith no comprueba que un `Email` tenga forma de correo ni que el valor de un
`Select` esté entre sus opciones. Si importa, compruébalo en un [trigger `beforeSave`](./07-cloud-code.md#triggers).

## Cambiar y borrar

- Los campos se cambian con `PUT` y se quitan con `DELETE` en `/zen/metadata/objects/<objeto>/fields/<campo>`. Los
  registros que ya había no se tocan.
- `DELETE /zen/metadata/objects/Obra` borra la definición del objeto, no la clase ni sus registros. Para eso,
  [`DELETE /schemas/Obra`](../referencia/05-esquemas-y-migraciones.md). Mientras la clase exista no se puede crear otro objeto
  con ese nombre.
- Un objeto no puede llamarse como una clase que ya existe, tuya o de una pieza.

## Importar un CSV

Para las clases del [CRM y el ERP](./65-crm-y-erp.md): `Contact`, `Lead`, `Deal`, `Account`, `Product`, `Employee` e
`Invoice`. La primera fila son los nombres de los campos, que da `GET /zen/csv/schema`.

```csv title="productos.csv"
sku,name,salePrice,stockQty
SILLA-1,Silla,80.5,5
MESA-1,Mesa,barata,1
```

```bash title="Primero sin guardar nada"
curl -sS "$ZEN/zen/csv/import/Product?dryRun=true" \
  -H "X-Parse-Application-Id: $APP" -H "X-Parse-Master-Key: $MASTER_KEY" -F file=@productos.csv
```

```json title="Respuesta"
{
  "dryRun": true,
  "totalRows": 2,
  "valid": 1,
  "errors": [{ "row": 3, "field": "salePrice", "message": "'barata' is not a number." }]
}
```

Sin `dryRun` guarda las filas que valen y dice cuáles no. Repetirlo las crea otra vez: no busca duplicados.

- Una fecha va como `2027-01-31`; un puntero, con el `objectId` a secas; una lista, en JSON (`["vip"]`).
- La columna `owner` dice de quién es cada registro. Sin ella, solo lo ve la master key.
- 10 MiB por archivo.

Para cualquier otra clase, y conservando `objectId` y fechas, está `POST /zen/import/<clase>`
([Rutas para paneles](./43-api-para-paneles.md)).

## Exportar

```bash
admin GET "/zen/csv/export/Product?fields=sku,name,stockQty"
zen GET "/zen/csv/export/Obra?fields=direccion,estado"
```

Sirve para cualquier clase, y da lo que quien llama puede leer por `/classes`: los permisos son los mismos. Las clases del
CRM y del ERP, solo con la master key. En el SDK, [`ZenithCSV`](./80-clases-del-sdk.md#csv-zenithcsv). Como mucho salen 10 000 filas; no avisa si había más, así que divide la exportación
con `where`. Una celda que empieza por `=`, `+`, `-` o `@` lleva delante un `'`, para que una hoja de cálculo no la ejecute.

## Relacionado

- Todas las rutas: [objetos personalizados](../referencia/33-objetos-personalizados.md) y [CSV](../referencia/39-csv.md).
